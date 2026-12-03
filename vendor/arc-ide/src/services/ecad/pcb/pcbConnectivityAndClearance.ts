/**
 * pcbConnectivityAndClearance.ts — Deterministic O(N) Spatial-Hash PCB Connectivity,
 * Copper Short Detector, Acute Acid-Trap Guard, and Physical-vs-Courtyard Classifier.
 * Strictly <= 500 lines. Zero mocks.
 */
import { HarnessViolation, KiCadBoardData, KiCadFootprint, KiCadLayerId, KiCadPad, KiCadZone } from './types';
import { collectTeardropFlankKeys, segKey } from './kicadSExprCopperLinter';

function padWorldPos(fp: KiCadFootprint, pad: KiCadPad): { x: number; y: number } {
  const rad = (fp.rotation * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return {
    x: fp.x + pad.relX * c - pad.relY * s,
    y: fp.y + pad.relX * s + pad.relY * c,
  };
}

function pointInPoly(x: number, y: number, poly: Array<{ x: number; y: number }>): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, yi = poly[i].y;
    const xj = poly[j].x, yj = poly[j].y;
    const intersect = (yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function distPtToSeg(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  if (l2 <= 1e-9) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function segSegIntersectDist(
  ax: number, ay: number, bx: number, by: number,
  cx: number, cy: number, dx: number, dy: number
): { dist: number; ix: number; iy: number } {
  const ccw = (p1x: number, p1y: number, p2x: number, p2y: number, p3x: number, p3y: number) =>
    (p3y - p1y) * (p2x - p1x) > (p2y - p1y) * (p3x - p1x);
  if (
    ccw(ax, ay, cx, cy, dx, dy) !== ccw(bx, by, cx, cy, dx, dy) &&
    ccw(ax, ay, bx, by, cx, cy) !== ccw(ax, ay, bx, by, dx, dy)
  ) {
    return { dist: 0, ix: (ax + bx + cx + dx) / 4, iy: (ay + by + cy + dy) / 4 };
  }
  const d1 = distPtToSeg(ax, ay, cx, cy, dx, dy);
  const d2 = distPtToSeg(bx, by, cx, cy, dx, dy);
  const d3 = distPtToSeg(cx, cy, ax, ay, bx, by);
  const d4 = distPtToSeg(dx, dy, ax, ay, bx, by);
  return { dist: Math.min(d1, d2, d3, d4), ix: (ax + cx) / 2, iy: (ay + cy) / 2 };
}

class UnionFind {
  private p: number[];
  constructor(n: number) { this.p = Array.from({ length: n }, (_, i) => i); }
  find(x: number): number {
    while (this.p[x] !== x) { this.p[x] = this.p[this.p[x]]; x = this.p[x]; }
    return x;
  }
  union(a: number, b: number) {
    const ra = this.find(a), rb = this.find(b);
    if (ra !== rb) this.p[rb] = ra;
  }
}

export function classifyFootprintCollision(
  a: KiCadFootprint,
  b: KiCadFootprint,
  overlapX: number,
  overlapY: number,
  mtvMag?: number
): 'ignore' | 'warning' | 'error' {
  const hasTht = a.pads.some((p) => p.type === 'thru_hole') || b.pads.some((p) => p.type === 'thru_hole');
  if (a.layer !== b.layer && !hasTht) return 'ignore';
  if (a.subsystem === 'Mechanical' || b.subsystem === 'Mechanical') return 'ignore';
  const minPen = mtvMag !== undefined ? mtvMag : Math.min(overlapX, overlapY);
  if (minPen < 0.15) return 'ignore';
  for (const pA of a.pads) {
    const wa = padWorldPos(a, pA);
    const degA = pA.rotation !== undefined ? -pA.rotation : a.rotation;
    const radA = (degA * Math.PI) / 180, cosA = Math.abs(Math.cos(radA)), sinA = Math.abs(Math.sin(radA));
    const hwa = (pA.width * cosA + pA.height * sinA) * 0.5;
    const hha = (pA.width * sinA + pA.height * cosA) * 0.5;
    for (const pB of b.pads) {
      const wb = padWorldPos(b, pB);
      const degB = pB.rotation !== undefined ? -pB.rotation : b.rotation;
      const radB = (degB * Math.PI) / 180, cosB = Math.abs(Math.cos(radB)), sinB = Math.abs(Math.sin(radB));
      const hwb = (pB.width * cosB + pB.height * sinB) * 0.5;
      const hhb = (pB.width * sinB + pB.height * cosB) * 0.5;
      const padDist = Math.hypot(wa.x - wb.x, wa.y - wb.y);
      const minPadClear = (Math.min(pA.width, pA.height) + Math.min(pB.width, pB.height)) * 0.5;
      if (padDist < minPadClear && Math.abs(wa.x - wb.x) < hwa + hwb - 0.05 && Math.abs(wa.y - wb.y) < hha + hhb - 0.05) {
        return 'error';
      }
    }
  }
  const centerDist = Math.hypot(a.x - b.x, a.y - b.y);
  const minBodyRadius = Math.min(a.bodyWidth, a.bodyLength, b.bodyWidth, b.bodyLength) * 0.55;
  if (centerDist < minBodyRadius) return 'error';
  return minPen >= 0.35 ? 'warning' : 'ignore';
}

export function computeRealBoardConnectivity(
  board: KiCadBoardData,
  zoneMeta: Array<KiCadZone & { minX: number; maxX: number; minY: number; maxY: number }>
): KiCadBoardData['unroutedNets'] {
  const byNet = new Map<string, {
    pads: Array<{ ref: string; padNum: string; x: number; y: number; r: number; hw: number; hh: number; layers: Set<string> }>;
    segs: Array<{ x1: number; y1: number; x2: number; y2: number; layer: string; width: number }>;
    vias: Array<{ x: number; y: number; r: number }>;
    zones: typeof zoneMeta;
  }>();

  const ensureNet = (netName: string) => {
    let bucket = byNet.get(netName);
    if (!bucket) {
      bucket = { pads: [], segs: [], vias: [], zones: [] };
      byNet.set(netName, bucket);
    }
    return bucket;
  };

  for (const fp of board.footprints) {
    for (const pad of fp.pads) {
      if (!pad.netName || pad.netId <= 0 || pad.netName.startsWith('unconnected-')) continue;
      const wp = padWorldPos(fp, pad);
      const expandedLayers = new Set<string>(pad.layers);
      if (expandedLayers.has('F&B.Cu')) {
        expandedLayers.add('F.Cu');
        expandedLayers.add('B.Cu');
      }
      if (pad.type === 'thru_hole') {
        expandedLayers.add('*.Cu');
      }
      const padDeg = pad.rotation !== undefined ? -pad.rotation : fp.rotation;
      const padRad = (padDeg * Math.PI) / 180;
      const pc = Math.abs(Math.cos(padRad)), ps = Math.abs(Math.sin(padRad));
      const hw = (pad.width * pc + pad.height * ps) * 0.5;
      const hh = (pad.width * ps + pad.height * pc) * 0.5;
      ensureNet(pad.netName).pads.push({
        ref: fp.ref,
        padNum: pad.number,
        x: wp.x,
        y: wp.y,
        r: Math.max(pad.width, pad.height) * 0.5,
        hw,
        hh,
        layers: expandedLayers,
      });
    }
  }
  for (const trk of board.tracks) {
    if (!trk.netName || trk.netId <= 0) continue;
    const b = ensureNet(trk.netName);
    for (let i = 0; i + 1 < trk.points.length; i++) {
      b.segs.push({
        x1: trk.points[i].x,
        y1: trk.points[i].y,
        x2: trk.points[i + 1].x,
        y2: trk.points[i + 1].y,
        layer: trk.layer,
        width: trk.width,
      });
    }
  }
  for (const v of board.vias) {
    if (!v.netName || v.netId <= 0) continue;
    ensureNet(v.netName).vias.push({ x: v.x, y: v.y, r: v.size * 0.5 });
  }
  for (const z of zoneMeta) {
    if (!z.netName || z.filled !== true) continue;
    ensureNet(z.netName).zones.push(z);
  }

  const unrouted: KiCadBoardData['unroutedNets'] = [];
  for (const [netName, b] of byNet.entries()) {
    if (b.pads.length < 2) continue;
    const P = b.pads.length;
    const S = b.segs.length;
    const V = b.vias.length;
    const uf = new UnionFind(P + S + V + b.zones.length);

    for (let pi = 0; pi < P; pi++) {
      const p = b.pads[pi];
      for (let zi = 0; zi < b.zones.length; zi++) {
        const z = b.zones[zi];
        if (!p.layers.has(z.layer) && !p.layers.has('*.Cu')) continue;
        if (p.x >= z.minX && p.x <= z.maxX && p.y >= z.minY && p.y <= z.maxY && pointInPoly(p.x, p.y, z.polygon)) {
          uf.union(pi, P + S + V + zi);
        }
      }
      for (let pj = pi + 1; pj < P; pj++) {
        const q = b.pads[pj];
        const commonLayer = p.layers.has('*.Cu') || q.layers.has('*.Cu') || [...p.layers].some(layer => q.layers.has(layer));
        if (commonLayer && Math.hypot(p.x - q.x, p.y - q.y) <= p.r + q.r) uf.union(pi, pj);
      }
    }

    const cell = 2.5;
    const segGrid = new Map<string, number[]>();
    const putSegCell = (cx: number, cy: number, si: number) => {
      const k = `${cx},${cy}`;
      let arr = segGrid.get(k);
      if (!arr) { arr = []; segGrid.set(k, arr); }
      arr.push(si);
    };
    for (let si = 0; si < S; si++) {
      const s = b.segs[si];
      for (let cx = Math.floor(Math.min(s.x1, s.x2) / cell); cx <= Math.floor(Math.max(s.x1, s.x2) / cell); cx++) {
        for (let cy = Math.floor(Math.min(s.y1, s.y2) / cell); cy <= Math.floor(Math.max(s.y1, s.y2) / cell); cy++) {
          putSegCell(cx, cy, si);
        }
      }
    }

    for (let si = 0; si < S; si++) {
      const s = b.segs[si];
      const seen = new Set<number>();
      for (let cx = Math.floor(Math.min(s.x1, s.x2) / cell) - 1; cx <= Math.floor(Math.max(s.x1, s.x2) / cell) + 1; cx++) {
        for (let cy = Math.floor(Math.min(s.y1, s.y2) / cell) - 1; cy <= Math.floor(Math.max(s.y1, s.y2) / cell) + 1; cy++) {
          for (const sj of segGrid.get(`${cx},${cy}`) || []) {
            if (sj <= si || seen.has(sj)) continue;
            seen.add(sj);
            const t = b.segs[sj];
            if (s.layer !== t.layer) continue;
            if (segSegIntersectDist(s.x1, s.y1, s.x2, s.y2, t.x1, t.y1, t.x2, t.y2).dist <= (s.width + t.width) * 0.5) {
              uf.union(P + si, P + sj);
            }
          }
        }
      }
      for (let zi = 0; zi < b.zones.length; zi++) {
        const z = b.zones[zi];
        if (s.layer !== z.layer) continue;
        if (
          (s.x1 >= z.minX && s.x1 <= z.maxX && s.y1 >= z.minY && s.y1 <= z.maxY && pointInPoly(s.x1, s.y1, z.polygon)) ||
          (s.x2 >= z.minX && s.x2 <= z.maxX && s.y2 >= z.minY && s.y2 <= z.maxY && pointInPoly(s.x2, s.y2, z.polygon))
        ) {
          uf.union(P + si, P + S + V + zi);
        }
      }
    }

    for (let pi = 0; pi < P; pi++) {
      const p = b.pads[pi];
      const cx0 = Math.floor(p.x / cell), cy0 = Math.floor(p.y / cell);
      for (let ox = -1; ox <= 1; ox++) {
        for (let oy = -1; oy <= 1; oy++) {
          for (const si of segGrid.get(`${cx0 + ox},${cy0 + oy}`) || []) {
            const s = b.segs[si];
            if (!p.layers.has(s.layer) && !p.layers.has('*.Cu')) continue;
            const tol = s.width * 0.5 + 0.04;
            const dCenter = distPtToSeg(p.x, p.y, s.x1, s.y1, s.x2, s.y2);
            const end1In = Math.abs(s.x1 - p.x) <= p.hw + tol && Math.abs(s.y1 - p.y) <= p.hh + tol;
            const end2In = Math.abs(s.x2 - p.x) <= p.hw + tol && Math.abs(s.y2 - p.y) <= p.hh + tol;
            if (dCenter <= Math.min(p.hw, p.hh) + tol || end1In || end2In) uf.union(pi, P + si);
          }
        }
      }
    }

    for (let vi = 0; vi < V; vi++) {
      const v = b.vias[vi];
      const cx0 = Math.floor(v.x / cell), cy0 = Math.floor(v.y / cell);
      for (let ox = -1; ox <= 1; ox++) {
        for (let oy = -1; oy <= 1; oy++) {
          for (const si of segGrid.get(`${cx0 + ox},${cy0 + oy}`) || []) {
            const s = b.segs[si];
            if (distPtToSeg(v.x, v.y, s.x1, s.y1, s.x2, s.y2) <= v.r) uf.union(P + S + vi, P + si);
          }
        }
      }
      for (let pi = 0; pi < P; pi++) {
        if (Math.hypot(v.x - b.pads[pi].x, v.y - b.pads[pi].y) <= Math.max(v.r, b.pads[pi].r)) uf.union(pi, P + S + vi);
      }
      for (let zi = 0; zi < b.zones.length; zi++) {
        const z = b.zones[zi];
        if (v.x >= z.minX && v.x <= z.maxX && v.y >= z.minY && v.y <= z.maxY && pointInPoly(v.x, v.y, z.polygon)) {
          uf.union(P + S + vi, P + S + V + zi);
        }
      }
    }

    const compReps = new Map<number, number>();
    for (let pi = 0; pi < P; pi++) {
      const root = uf.find(pi);
      if (!compReps.has(root)) compReps.set(root, pi);
    }
    if (compReps.size > 1) {
      const reps = Array.from(compReps.values());
      const a = b.pads[reps[0]];
      const c = b.pads[reps[1]];
      unrouted.push({
        id: `unrouted_${netName}_${a.ref}_${a.padNum}_${c.ref}_${c.padNum}`,
        netName,
        fromRef: a.ref,
        fromPad: a.padNum,
        fromX: a.x,
        fromY: a.y,
        toRef: c.ref,
        toPad: c.padNum,
        toX: c.x,
        toY: c.y,
      });
    }
  }
  return unrouted;
}

export function checkCopperClearancesAndAcids(
  board: KiCadBoardData,
  minClearanceMm = 0.12
): HarnessViolation[] {
  const violations: HarnessViolation[] = [];
  const cell = 2.0;
  const grid = new Map<string, number[]>();
  const flatSegs: Array<{ id?: string; netId: number; netName: string; layer: KiCadLayerId; width: number; x1: number; y1: number; x2: number; y2: number }> = [];
  for (const t of board.tracks) {
    if (t.netId <= 0) continue;
    for (let i = 0; i + 1 < t.points.length; i++) {
      const idx = flatSegs.length;
      const s = { id: t.id, netId: t.netId, netName: t.netName, layer: t.layer, width: t.width, x1: t.points[i].x, y1: t.points[i].y, x2: t.points[i + 1].x, y2: t.points[i + 1].y };
      flatSegs.push(s);
      for (let cx = Math.floor(Math.min(s.x1, s.x2) / cell); cx <= Math.floor(Math.max(s.x1, s.x2) / cell); cx++) {
        for (let cy = Math.floor(Math.min(s.y1, s.y2) / cell); cy <= Math.floor(Math.max(s.y1, s.y2) / cell); cy++) {
          const k = `${s.layer}:${cx},${cy}`;
          let arr = grid.get(k);
          if (!arr) { arr = []; grid.set(k, arr); }
          arr.push(idx);
        }
      }
    }
  }

  const reportedShorts = new Set<string>();
  for (let i = 0; i < flatSegs.length; i++) {
    const a = flatSegs[i];
    const seen = new Set<number>();
    for (let cx = Math.floor(Math.min(a.x1, a.x2) / cell) - 1; cx <= Math.floor(Math.max(a.x1, a.x2) / cell) + 1; cx++) {
      for (let cy = Math.floor(Math.min(a.y1, a.y2) / cell) - 1; cy <= Math.floor(Math.max(a.y1, a.y2) / cell) + 1; cy++) {
        for (const j of grid.get(`${a.layer}:${cx},${cy}`) || []) {
          if (j <= i || seen.has(j)) continue;
          seen.add(j);
          const b = flatSegs[j];
          if (a.netId === b.netId) continue;
          const res = segSegIntersectDist(a.x1, a.y1, a.x2, a.y2, b.x1, b.y1, b.x2, b.y2);
          if (res.dist - (a.width + b.width) * 0.5 < -0.02) {
            const pairKey = [a.netName, b.netName, a.layer].sort().join('|');
            if (!reportedShorts.has(pairKey)) {
              reportedShorts.add(pairKey);
              violations.push({
                id: `VIO_SHORT_${a.netId}_${b.netId}_${violations.length}`,
                stageId: 'STAGE_05',
                checkCode: 'CHK_05_COPPER_SHORT',
                severity: 'error',
                category: 'copper_short',
                title: `Copper Short on ${a.layer}: [${a.netName}] ∩ [${b.netName}]`,
                description: `Tracks of different nets "${a.netName}" and "${b.netName}" overlap on ${a.layer} at (${res.ix.toFixed(2)}, ${res.iy.toFixed(2)}).`,
                remediation: `Reroute "${b.netName}" with >= ${minClearanceMm.toFixed(2)}mm clearance from "${a.netName}".`,
                x: res.ix,
                y: res.iy,
                layer: a.layer,
                affectedRefs: [a.netName, b.netName],
              });
            }
          }
        }
      }
    }
  }

  const tdFlankKeys = collectTeardropFlankKeys(board, flatSegs);
  const vertexMap = new Map<string, Array<{ px: number; py: number; nx: number; ny: number; netId: number; netName: string; layer: KiCadLayerId }>>();
  for (const s of flatSegs) {
    if (tdFlankKeys.has(segKey(s.netId, s.layer, s.x1, s.y1, s.x2, s.y2))) continue;
    if (Math.hypot(s.x2 - s.x1, s.y2 - s.y1) < 0.25) continue;
    const ka = `${s.netId}:${s.layer}:${Math.round(s.x1 * 1000)},${Math.round(s.y1 * 1000)}`;
    const kb = `${s.netId}:${s.layer}:${Math.round(s.x2 * 1000)},${Math.round(s.y2 * 1000)}`;
    if (!vertexMap.has(ka)) vertexMap.set(ka, []);
    if (!vertexMap.has(kb)) vertexMap.set(kb, []);
    vertexMap.get(ka)!.push({ px: s.x1, py: s.y1, nx: s.x2, ny: s.y2, netId: s.netId, netName: s.netName, layer: s.layer });
    vertexMap.get(kb)!.push({ px: s.x2, py: s.y2, nx: s.x1, ny: s.y1, netId: s.netId, netName: s.netName, layer: s.layer });
  }

  const padsByNet = new Map<number, Array<{ x: number; y: number; r: number }>>();
  for (const fp of board.footprints) {
    for (const p of fp.pads) {
      if (p.netId <= 0) continue;
      const wp = padWorldPos(fp, p);
      if (!padsByNet.has(p.netId)) padsByNet.set(p.netId, []);
      padsByNet.get(p.netId)!.push({ x: wp.x, y: wp.y, r: Math.max(p.width, p.height) * 0.5 + 0.14 });
    }
  }

  for (const list of vertexMap.values()) {
    if (list.length < 2) continue;
    const v0 = list[0];
    if ((padsByNet.get(v0.netId) || []).some((p) => Math.hypot(v0.px - p.x, v0.py - p.y) <= p.r)) continue;
    if (board.vias.some((v) => v.netId === v0.netId && Math.hypot(v0.px - v.x, v0.py - v.y) <= v.size * 0.5 + 0.14)) continue;
    if (board.zones.some((z) => z.layer === v0.layer && z.netName === v0.netName && pointInPoly(v0.px, v0.py, z.polygon))) continue;

    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i], b = list[j];
        const ux = a.nx - v0.px, uy = a.ny - v0.py;
        const vx = b.nx - v0.px, vy = b.ny - v0.py;
        const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
        if (lu > 0.2 && lv > 0.2) {
          const deg = (Math.acos(Math.max(-1, Math.min(1, (ux * vx + uy * vy) / (lu * lv)))) * 180) / Math.PI;
          if (deg > 2 && deg < 87.5) {
            violations.push({
              id: `VIO_ACID_${v0.netId}_${violations.length}`,
              stageId: 'STAGE_05',
              checkCode: 'CHK_05_ACUTE_ACID_TRAPS',
              severity: deg < 60 ? 'error' : 'warning',
              category: 'acute_angle',
              title: `Exposed Acute Trace Angle (${deg.toFixed(1)}°) on [${v0.netName}]`,
              description: `Copper segments on ${v0.layer} meet at ${deg.toFixed(1)}° at (${v0.px.toFixed(2)}, ${v0.py.toFixed(2)}).`,
              remediation: `Miter corner to >= 90° (135° octilinear bend).`,
              x: v0.px,
              y: v0.py,
              layer: v0.layer,
              affectedRefs: [v0.netName],
            });
          }
        }
      }
    }
  }
  return violations;
}

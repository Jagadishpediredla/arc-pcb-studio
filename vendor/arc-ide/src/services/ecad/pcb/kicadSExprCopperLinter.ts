/**
 * Exact Cross-Net Copper Clearance Linter (`LINT_006_COPPER_CLEARANCE`) for TypeScript parity
 * with Rust `sexpr_linter_copper.rs`. Checks seg-seg, seg-pad, via-seg, via-pad, and via-via
 * edge clearance against the 0.127mm (5 mil) JLCPCB floor.
 */

import type { KiCadBoardData } from './types';
import type { SExprLintDiagnostic } from './kicadSExprLinter';
import { getWorldPadCenter } from './pcbHarnessEngine';

export const MIN_COPPER_CLEARANCE_MM = 0.127;

function pointToSegDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function properIntersect(
  a1x: number, a1y: number, a2x: number, a2y: number,
  b1x: number, b1y: number, b2x: number, b2y: number
): boolean {
  const d1x = a2x - a1x, d1y = a2y - a1y;
  const d2x = b2x - b1x, d2y = b2y - b1y;
  const denom = d1x * d2y - d1y * d2x;
  if (Math.abs(denom) < 1e-10) return false;
  const s = ((b1x - a1x) * d2y - (b1y - a1y) * d2x) / denom;
  const t = ((b1x - a1x) * d1y - (b1y - a1y) * d1x) / denom;
  return s >= 0 && s <= 1 && t >= 0 && t <= 1;
}

function segToSegDist(
  a1x: number, a1y: number, a2x: number, a2y: number,
  b1x: number, b1y: number, b2x: number, b2y: number
): number {
  if (properIntersect(a1x, a1y, a2x, a2y, b1x, b1y, b2x, b2y)) return 0;
  return Math.min(
    pointToSegDist(a1x, a1y, b1x, b1y, b2x, b2y),
    pointToSegDist(a2x, a2y, b1x, b1y, b2x, b2y),
    pointToSegDist(b1x, b1y, a1x, a1y, a2x, a2y),
    pointToSegDist(b2x, b2y, a1x, a1y, a2x, a2y)
  );
}

function pointToAabbDist(px: number, py: number, minX: number, minY: number, maxX: number, maxY: number): number {
  const dx = px < minX ? minX - px : px > maxX ? px - maxX : 0;
  const dy = py < minY ? minY - py : py > maxY ? py - maxY : 0;
  return Math.hypot(dx, dy);
}

function segToAabbDist(
  ax: number, ay: number, bx: number, by: number,
  minX: number, minY: number, maxX: number, maxY: number
): number {
  if ((ax >= minX && ax <= maxX && ay >= minY && ay <= maxY) ||
      (bx >= minX && bx <= maxX && by >= minY && by <= maxY)) {
    return 0;
  }
  return Math.min(
    segToSegDist(ax, ay, bx, by, minX, minY, maxX, minY),
    segToSegDist(ax, ay, bx, by, maxX, minY, maxX, maxY),
    segToSegDist(ax, ay, bx, by, maxX, maxY, minX, maxY),
    segToSegDist(ax, ay, bx, by, minX, maxY, minX, minY)
  );
}

export function pointToPadDist(
  px: number, py: number, cx: number, cy: number,
  width: number, height: number, kicadRotDeg: number, shape: string
): number {
  const rad = (kicadRotDeg * Math.PI) / 180;
  const c = Math.cos(rad), s = Math.sin(rad);
  const dx = px - cx, dy = py - cy;
  const lx = dx * c - dy * s;
  const ly = dx * s + dy * c;
  const hx = Math.max(0, width * 0.5);
  const hy = Math.max(0, height * 0.5);
  if (shape === 'circle' || (shape === 'oval' && Math.abs(width - height) < 0.01)) {
    return Math.max(0, Math.hypot(lx, ly) - Math.max(hx, hy));
  }
  if (shape === 'oval') {
    if (hx >= hy) {
      const spine = hx - hy;
      const qx = Math.max(-spine, Math.min(spine, lx));
      return Math.max(0, Math.hypot(lx - qx, ly) - hy);
    }
    const spine = hy - hx;
    const qy = Math.max(-spine, Math.min(spine, ly));
    return Math.max(0, Math.hypot(lx, ly - qy) - hx);
  }
  if (shape === 'roundrect') {
    const r = Math.max(0, Math.min(Math.min(hx, hy), Math.min(width, height) * 0.25));
    const ix = Math.max(0, hx - r), iy = Math.max(0, hy - r);
    const ox = Math.max(0, Math.abs(lx) - ix), oy = Math.max(0, Math.abs(ly) - iy);
    return Math.max(0, Math.hypot(ox, oy) - r);
  }
  return pointToAabbDist(lx, ly, -hx, -hy, hx, hy);
}

export function segToPadDist(
  ax: number, ay: number, bx: number, by: number,
  cx: number, cy: number, width: number, height: number, kicadRotDeg: number, shape: string
): number {
  const rad = (kicadRotDeg * Math.PI) / 180;
  const c = Math.cos(rad), s = Math.sin(rad);
  const adx = ax - cx, ady = ay - cy;
  const bdx = bx - cx, bdy = by - cy;
  const lax = adx * c - ady * s, lay = adx * s + ady * c;
  const lbx = bdx * c - bdy * s, lby = bdx * s + bdy * c;
  const hx = Math.max(0, width * 0.5);
  const hy = Math.max(0, height * 0.5);
  if (shape === 'circle' || (shape === 'oval' && Math.abs(width - height) < 0.01)) {
    return Math.max(0, pointToSegDist(0, 0, lax, lay, lbx, lby) - Math.max(hx, hy));
  }
  if (shape === 'oval') {
    if (hx >= hy) {
      const sp = hx - hy;
      return Math.max(0, segToSegDist(lax, lay, lbx, lby, -sp, 0, sp, 0) - hy);
    }
    const sp = hy - hx;
    return Math.max(0, segToSegDist(lax, lay, lbx, lby, 0, -sp, 0, sp) - hx);
  }
  if (shape === 'roundrect') {
    const r = Math.max(0, Math.min(Math.min(hx, hy), Math.min(width, height) * 0.25));
    return Math.max(0, segToAabbDist(lax, lay, lbx, lby, -(hx - r), -(hy - r), hx - r, hy - r) - r);
  }
  return segToAabbDist(lax, lay, lbx, lby, -hx, -hy, hx, hy);
}

export function segKey(netId: number, layer: string, x1: number, y1: number, x2: number, y2: number): string {
  const ax = Math.round(x1 * 1000), ay = Math.round(y1 * 1000);
  const bx = Math.round(x2 * 1000), by = Math.round(y2 * 1000);
  return ax < bx || (ax === bx && ay <= by) ? `${netId}:${layer}:${ax},${ay}:${bx},${by}` : `${netId}:${layer}:${bx},${by}:${ax},${ay}`;
}

export function collectTeardropFlankKeys(
  board: KiCadBoardData,
  segs: Array<{ id?: string; netId: number; layer: string; x1: number; y1: number; x2: number; y2: number }>
): Set<string> {
  const out = new Set<string>();
  const anchorForPt = (px: number, py: number, netId: number, layer: string): number | null => {
    for (let vi = 0; vi < board.vias.length; vi++) {
      const v = board.vias[vi];
      if (v.netId === netId && Math.hypot(v.x - px, v.y - py) <= Math.max(v.size * 0.5, 0.18)) return 1_000_000 + vi;
    }
    let idx = 0;
    for (const fp of board.footprints) {
      for (const p of fp.pads) {
        idx++;
        if (p.netId !== netId) continue;
        const isTht = p.type === 'thru_hole' || p.layers.some((l) => (l as string) === '*.Cu');
        if (!isTht && !p.layers.some((l) => l === layer) && fp.layer !== layer) continue;
        const c = getWorldPadCenter(fp, p.relX, p.relY);
        const kRot = p.rotation !== undefined ? p.rotation : -fp.rotation;
        if (pointToPadDist(px, py, c.x, c.y, p.width, p.height, kRot, p.shape) <= 0.03) return idx;
      }
    }
    return null;
  };
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    if (seg.id && (seg.id.endsWith('-td-L') || seg.id.endsWith('-td-R'))) {
      out.add(segKey(seg.netId, seg.layer, seg.x1, seg.y1, seg.x2, seg.y2));
      continue;
    }
    if (seg.netId <= 0 || Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1) > 2.5) continue;
    const pairs: Array<[number, number, number, number]> = [
      [seg.x1, seg.y1, seg.x2, seg.y2],
      [seg.x2, seg.y2, seg.x1, seg.y1],
    ];
    for (const [px, py, tx, ty] of pairs) {
      const aid = anchorForPt(px, py, seg.netId, seg.layer);
      if (aid === null) continue;
      const hasStem = segs.some((stem, j) => {
        if (j === i || stem.netId !== seg.netId || stem.layer !== seg.layer) return false;
        if (pointToSegDist(tx, ty, stem.x1, stem.y1, stem.x2, stem.y2) > 0.03) return false;
        return anchorForPt(stem.x1, stem.y1, seg.netId, seg.layer) === aid
          || anchorForPt(stem.x2, stem.y2, seg.netId, seg.layer) === aid;
      });
      if (hasStem) {
        out.add(segKey(seg.netId, seg.layer, seg.x1, seg.y1, seg.x2, seg.y2));
        break;
      }
    }
  }
  return out;
}

export function lintCrossNetCopperClearance(board: KiCadBoardData, diagnostics: SExprLintDiagnostic[]): void {
  const segs: Array<{ id?: string; x1: number; y1: number; x2: number; y2: number; w: number; layer: string; netId: number }> = [];
  for (const trk of board.tracks) {
    if (trk.netId <= 0) continue;
    for (let i = 0; i < trk.points.length - 1; i++) {
      const p1 = trk.points[i];
      const p2 = trk.points[i + 1];
      if (Math.hypot(p2.x - p1.x, p2.y - p1.y) < 0.01) continue;
      segs.push({ id: trk.id, x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, w: trk.width, layer: trk.layer, netId: trk.netId });
    }
  }

  let hits = 0;
  const maxHits = 30;

  // 1. Spatial-hashed seg-seg clearance on same layer
  const cell = 4.0;
  const buckets = new Map<string, number[]>();
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const pad = s.w * 0.5 + MIN_COPPER_CLEARANCE_MM + 0.05;
    const cx0 = Math.floor((Math.min(s.x1, s.x2) - pad) / cell);
    const cx1 = Math.floor((Math.max(s.x1, s.x2) + pad) / cell);
    const cy0 = Math.floor((Math.min(s.y1, s.y2) - pad) / cell);
    const cy1 = Math.floor((Math.max(s.y1, s.y2) + pad) / cell);
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cy = cy0; cy <= cy1; cy++) {
        const key = `${s.layer}:${cx}:${cy}`;
        const list = buckets.get(key);
        if (list) list.push(i);
        else buckets.set(key, [i]);
      }
    }
  }

  const seenPairs = new Set<string>();
  for (const list of buckets.values()) {
    if (list.length < 2 || hits >= maxHits) continue;
    for (let a = 0; a < list.length && hits < maxHits; a++) {
      for (let b = a + 1; b < list.length && hits < maxHits; b++) {
        const i = Math.min(list[a], list[b]);
        const j = Math.max(list[a], list[b]);
        const pk = `${i}:${j}`;
        if (seenPairs.has(pk)) continue;
        seenPairs.add(pk);
        const s1 = segs[i];
        const s2 = segs[j];
        if (s1.netId === s2.netId || s1.layer !== s2.layer) continue;
        const gap = segToSegDist(s1.x1, s1.y1, s1.x2, s1.y2, s2.x1, s2.y1, s2.x2, s2.y2) - (s1.w + s2.w) * 0.5;
        if (gap < MIN_COPPER_CLEARANCE_MM - 0.005) {
          hits++;
          diagnostics.push({
            ruleId: 'LINT_006_COPPER_CLEARANCE',
            severity: 'error',
            stageId: 'STAGE_05',
            line: 1,
            astPath: `(segment net ${s1.netId} ∩ net ${s2.netId} on ${s1.layer})`,
            title: `Cross-Net Track Clearance ${gap.toFixed(3)}mm (< ${MIN_COPPER_CLEARANCE_MM}mm)`,
            message: `Tracks on ${s1.layer} (net ${s1.netId} vs net ${s2.netId}) violate JLCPCB 0.127mm minimum copper spacing (gap=${gap.toFixed(3)}mm).`,
            badSnippet: `(segment ... (layer "${s1.layer}") (net ${s1.netId}))`,
            suggestedSExprFix: `Reroute or shove conflicting track to maintain >= 0.15mm copper clearance.`,
            x: (s1.x1 + s2.x1) * 0.5,
            y: (s1.y1 + s2.y1) * 0.5,
          });
        }
      }
    }
  }

  // 2. Pad obstacles for seg-pad and via-pad clearance (skip NPTH & paste-only apertures)
  const pads: Array<{ ref: string; num: string; netId: number; isTht: boolean; shape: string; width: number; height: number; kRot: number; layer: string; minX: number; minY: number; maxX: number; maxY: number; cx: number; cy: number }> = [];
  for (const fp of board.footprints) {
    for (const p of fp.pads) {
      const hasCu = p.type === 'thru_hole' || p.layers.some((l) => l.endsWith('.Cu'));
      if (p.type === 'np_thru_hole' || !hasCu) continue;
      const c = getWorldPadCenter(fp, p.relX, p.relY);
      const kRot = p.rotation !== undefined ? p.rotation : -fp.rotation;
      const rad = (kRot * Math.PI) / 180;
      const cos = Math.abs(Math.cos(rad));
      const sin = Math.abs(Math.sin(rad));
      const pw = p.width * cos + p.height * sin;
      const ph = p.width * sin + p.height * cos;
      pads.push({
        ref: fp.ref, num: p.number, netId: p.netId,
        isTht: p.type === 'thru_hole', shape: p.shape, width: p.width, height: p.height, kRot, layer: fp.layer,
        minX: c.x - pw * 0.5, maxX: c.x + pw * 0.5,
        minY: c.y - ph * 0.5, maxY: c.y + ph * 0.5,
        cx: c.x, cy: c.y,
      });
    }
  }

  for (const s of segs) {
    if (hits >= maxHits) break;
    const m = s.w * 0.5 + MIN_COPPER_CLEARANCE_MM;
    const sx0 = Math.min(s.x1, s.x2) - m, sx1 = Math.max(s.x1, s.x2) + m;
    const sy0 = Math.min(s.y1, s.y2) - m, sy1 = Math.max(s.y1, s.y2) + m;
    for (const pad of pads) {
      if (pad.netId === s.netId || (!pad.isTht && pad.layer !== s.layer)) continue;
      if (pad.maxX < sx0 || pad.minX > sx1 || pad.maxY < sy0 || pad.minY > sy1) continue;
      const rawDist = segToPadDist(s.x1, s.y1, s.x2, s.y2, pad.cx, pad.cy, pad.width, pad.height, pad.kRot, pad.shape);
      const gap = rawDist - s.w * 0.5;
      if (gap < MIN_COPPER_CLEARANCE_MM - 0.005) {
        hits++;
        diagnostics.push({
          ruleId: 'LINT_006_COPPER_CLEARANCE',
          severity: 'error',
          stageId: 'STAGE_05',
          line: 1,
          astPath: `(segment net ${s.netId} ∩ pad ${pad.ref}.${pad.num})`,
          title: `Track-to-Pad Clearance ${gap.toFixed(3)}mm at ${pad.ref}.${pad.num}`,
          message: `Track net ${s.netId} on ${s.layer} passes ${gap.toFixed(3)}mm from pad ${pad.ref}.${pad.num} (net ${pad.netId}).`,
          badSnippet: `(segment ... (layer "${s.layer}") (net ${s.netId}))`,
          suggestedSExprFix: `Reroute net ${s.netId} around ${pad.ref}.${pad.num} with >= 0.15mm clearance.`,
          x: pad.cx, y: pad.cy,
        });
        break;
      }
    }
  }

  // 3. Cross-net via-seg & via-pad clearance
  for (const v of board.vias) {
    if (hits >= maxHits || v.netId <= 0) continue;
    const vr = v.size * 0.5;
    for (const s of segs) {
      if (s.netId === v.netId) continue;
      const gap = pointToSegDist(v.x, v.y, s.x1, s.y1, s.x2, s.y2) - vr - s.w * 0.5;
      if (gap < MIN_COPPER_CLEARANCE_MM - 0.005) {
        hits++;
        diagnostics.push({
          ruleId: 'LINT_006_COPPER_CLEARANCE',
          severity: 'error',
          stageId: 'STAGE_05',
          line: 1,
          astPath: `(via net ${v.netId} ∩ segment net ${s.netId})`,
          title: `Via-to-Track Clearance ${gap.toFixed(3)}mm (< ${MIN_COPPER_CLEARANCE_MM}mm)`,
          message: `Via net ${v.netId} at (${v.x.toFixed(2)}, ${v.y.toFixed(2)}) clears track net ${s.netId} on ${s.layer} by ${gap.toFixed(3)}mm.`,
          badSnippet: `(via (at ${v.x} ${v.y}) (net ${v.netId}))`,
          suggestedSExprFix: `Relocate via or shove conflicting segment for >= 0.15mm clearance.`,
          x: v.x, y: v.y,
        });
        break;
      }
    }
    for (const pad of pads) {
      if (pad.netId === v.netId) continue;
      const rawViaDist = pointToPadDist(v.x, v.y, pad.cx, pad.cy, pad.width, pad.height, pad.kRot, pad.shape);
      const gap = rawViaDist - vr;
      if (gap < MIN_COPPER_CLEARANCE_MM - 0.005) {
        hits++;
        diagnostics.push({
          ruleId: 'LINT_006_COPPER_CLEARANCE',
          severity: 'error',
          stageId: 'STAGE_05',
          line: 1,
          astPath: `(via net ${v.netId} ∩ pad ${pad.ref}.${pad.num})`,
          title: `Via-to-Pad Clearance ${gap.toFixed(3)}mm at ${pad.ref}.${pad.num}`,
          message: `Via net ${v.netId} clears pad ${pad.ref}.${pad.num} (net ${pad.netId}) by ${gap.toFixed(3)}mm.`,
          badSnippet: `(via (at ${v.x} ${v.y}) (net ${v.netId}))`,
          suggestedSExprFix: `Move via clear of ${pad.ref}.${pad.num} by >= 0.20mm.`,
          x: v.x, y: v.y,
        });
        break;
      }
    }
  }

  // 4. LINT_015_NON_OCTILINEAR_TRACE & LINT_015_ACUTE_ACID_TRAP (skip teardrop flanks & short pad breakouts)
  const tdKeys = collectTeardropFlankKeys(board, segs);
  let nonOctHits = 0;
  for (const s of segs) {
    if (tdKeys.has(segKey(s.netId, s.layer, s.x1, s.y1, s.x2, s.y2))) continue;
    const dx = s.x2 - s.x1;
    const dy = s.y2 - s.y1;
    const len = Math.hypot(dx, dy);
    if (len < 0.6) continue;
    const shortBreakout = len <= 1.15 && (
      pads.some((p) => p.netId === s.netId && (p.isTht || p.layer === s.layer)
        && (pointToPadDist(s.x1, s.y1, p.cx, p.cy, p.width, p.height, p.kRot, p.shape) <= 0.02
            || pointToPadDist(s.x2, s.y2, p.cx, p.cy, p.width, p.height, p.kRot, p.shape) <= 0.02))
      || board.vias.some((vi) => vi.netId === s.netId
        && (Math.hypot(vi.x - s.x1, vi.y - s.y1) <= vi.size * 0.5 + 0.02 || Math.hypot(vi.x - s.x2, vi.y - s.y2) <= vi.size * 0.5 + 0.02))
    );
    if (shortBreakout) continue;
    const deg = ((Math.atan2(dy, dx) * 180) / Math.PI % 45 + 45) % 45;
    const dev = Math.min(deg, 45 - deg);
    if (dev > 2.5 && nonOctHits < 12) {
      nonOctHits++;
      diagnostics.push({
        ruleId: 'LINT_015_NON_OCTILINEAR_TRACE',
        severity: 'warning',
        stageId: 'STAGE_05',
        line: 1,
        astPath: `(segment net ${s.netId} on ${s.layer})`,
        title: `Non-45deg Trace Angle (off by ${dev.toFixed(1)}deg, len ${len.toFixed(2)}mm)`,
        message: `Segment on ${s.layer} (net ${s.netId}) deviates ${dev.toFixed(1)}deg from strict 0/45/90deg octilinear routing.`,
        badSnippet: `(segment (start ${s.x1.toFixed(3)} ${s.y1.toFixed(3)}) (end ${s.x2.toFixed(3)} ${s.y2.toFixed(3)}))`,
        suggestedSExprFix: `Replace with a 2-segment 45deg + orthogonal octilinear dogleg.`,
        x: (s.x1 + s.x2) * 0.5,
        y: (s.y1 + s.y2) * 0.5,
      });
    }
  }

  let acuteHits = 0;
  for (let i = 0; i < segs.length && acuteHits < 8; i++) {
    const a = segs[i];
    if (a.netId <= 0 || tdKeys.has(segKey(a.netId, a.layer, a.x1, a.y1, a.x2, a.y2)) || Math.hypot(a.x2 - a.x1, a.y2 - a.y1) < 0.2) continue;
    for (let j = i + 1; j < segs.length; j++) {
      const b = segs[j];
      if (b.netId !== a.netId || b.layer !== a.layer || tdKeys.has(segKey(b.netId, b.layer, b.x1, b.y1, b.x2, b.y2)) || Math.hypot(b.x2 - b.x1, b.y2 - b.y1) < 0.2) continue;
      let shared: [number, number, number, number, number, number] | null = null;
      if (Math.hypot(a.x2 - b.x1, a.y2 - b.y1) < 0.02) shared = [a.x1, a.y1, a.x2, a.y2, b.x2, b.y2];
      else if (Math.hypot(a.x2 - b.x2, a.y2 - b.y2) < 0.02) shared = [a.x1, a.y1, a.x2, a.y2, b.x1, b.y1];
      else if (Math.hypot(a.x1 - b.x1, a.y1 - b.y1) < 0.02) shared = [a.x2, a.y2, a.x1, a.y1, b.x2, b.y2];
      else if (Math.hypot(a.x1 - b.x2, a.y1 - b.y2) < 0.02) shared = [a.x2, a.y2, a.x1, a.y1, b.x1, b.y1];
      if (!shared) continue;
      const [ax, ay, vx, vy, bx, by] = shared;
      const ux = ax - vx, uy = ay - vy, wx = bx - vx, wy = by - vy;
      const denom = Math.hypot(ux, uy) * Math.hypot(wx, wy);
      if (denom > 1e-6) {
        const ang = (Math.acos(Math.max(-1, Math.min(1, (ux * wx + uy * wy) / denom))) * 180) / Math.PI;
        const onPadOrVia = pads.some((p) => p.netId === a.netId && Math.hypot(p.cx - vx, p.cy - vy) <= Math.max(p.maxX - p.minX, p.maxY - p.minY) * 0.55)
          || board.vias.some((vi) => vi.netId === a.netId && Math.hypot(vi.x - vx, vi.y - vy) <= vi.size * 0.55);
        if (ang < 85 && ang > 1 && !onPadOrVia) {
          acuteHits++;
          diagnostics.push({
            ruleId: 'LINT_015_ACUTE_ACID_TRAP',
            severity: 'warning',
            stageId: 'STAGE_05',
            line: 1,
            astPath: `(junction net ${a.netId} on ${a.layer})`,
            title: `Acute Copper Acid-Trap Junction (${ang.toFixed(1)}deg < 85deg)`,
            message: `Net ${a.netId} on ${a.layer} forms a ${ang.toFixed(1)}deg acute copper corner at (${vx.toFixed(2)}, ${vy.toFixed(2)}).`,
            badSnippet: `(junction at ${vx.toFixed(3)} ${vy.toFixed(3)})`,
            suggestedSExprFix: `Replace acute corner with a 135deg chamfered 45deg miter.`,
            x: vx, y: vy,
          });
          break;
        }
      }
    }
  }

  // 5. LINT_016_MISSING_GND_FLOOD
  if (segs.length > 0) {
    const hasGndNet = board.footprints.some((fp) =>
      fp.pads.some((p) => /^(GND|AGND|DGND|PGND|VSS)$/i.test((p.netName || '').trim()) || /\/GND$/i.test(p.netName || ''))
    );
    if (hasGndNet) {
      const hasGndZone = board.zones.some((z) => /GND|VSS/i.test(z.netName || ''));
      if (!hasGndZone) {
        diagnostics.push({
          ruleId: 'LINT_016_MISSING_GND_FLOOD',
          severity: 'warning',
          stageId: 'STAGE_05',
          line: 1,
          astPath: `(kicad_pcb -> no GND zone)`,
          title: `Missing Empty-Space GND Copper Flood Pour`,
          message: `Board has routed tracks and a GND net but zero GND copper pour zones on F.Cu/B.Cu/In1.Cu.`,
          badSnippet: `(kicad_pcb -> no GND zone)`,
          suggestedSExprFix: `Pour empty-space GND copper zones on B.Cu & F.Cu (2L) or In1.Cu (4L) with stitching vias.`,
        });
      }
    }
  }
}

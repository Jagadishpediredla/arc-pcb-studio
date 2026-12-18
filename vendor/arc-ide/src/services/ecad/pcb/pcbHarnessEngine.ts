import { HarnessViolation, KiCadBoardData, KiCadFootprint } from './types';
import { checkCopperClearancesAndAcids, classifyFootprintCollision, computeRealBoardConnectivity } from './pcbConnectivityAndClearance';

export interface Obb2D {
  cx: number;
  cy: number;
  halfW: number;
  halfH: number;
  ux: number;
  uy: number;
  vx: number;
  vy: number;
}

export function getFootprintObb(fp: KiCadFootprint): Obb2D {
  const rad = (fp.rotation * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    cx: fp.x,
    cy: fp.y,
    halfW: fp.courtyardWidth / 2,
    halfH: fp.courtyardLength / 2,
    ux: cos,
    uy: sin,
    vx: -sin,
    vy: cos,
  };
}

/**
 * Exact 2D Separating Axis Theorem (SAT) intersection test for Oriented Bounding Boxes (OBB).
 * Accurately handles 0°, 45°, 90°, and arbitrary-angle footprints without AABB corner inflation.
 */
export function computeObbIntersection(
  a: Obb2D,
  b: Obb2D
): { overlaps: boolean; overlapX: number; overlapY: number; mtvX: number; mtvY: number } {
  const dx = b.cx - a.cx;
  const dy = b.cy - a.cy;
  const axes = [
    { x: a.ux, y: a.uy },
    { x: a.vx, y: a.vy },
    { x: b.ux, y: b.uy },
    { x: b.vx, y: b.vy },
  ];

  let minOverlap = Infinity;
  let minAxisX = 1;
  let minAxisY = 0;

  for (const ax of axes) {
    const projDist = Math.abs(dx * ax.x + dy * ax.y);
    const rA =
      a.halfW * Math.abs(a.ux * ax.x + a.uy * ax.y) +
      a.halfH * Math.abs(a.vx * ax.x + a.vy * ax.y);
    const rB =
      b.halfW * Math.abs(b.ux * ax.x + b.uy * ax.y) +
      b.halfH * Math.abs(b.vx * ax.x + b.vy * ax.y);
    const overlap = rA + rB - projDist;
    if (overlap <= 0.05) {
      return { overlaps: false, overlapX: 0, overlapY: 0, mtvX: 0, mtvY: 0 };
    }
    if (overlap < minOverlap) {
      minOverlap = overlap;
      const dot = dx * ax.x + dy * ax.y;
      const sign = dot >= 0 ? 1 : -1;
      minAxisX = ax.x * sign;
      minAxisY = ax.y * sign;
    }
  }

  return {
    overlaps: true,
    overlapX: Math.max(0.25, Math.abs(minOverlap * minAxisX) || minOverlap),
    overlapY: Math.max(0.25, Math.abs(minOverlap * minAxisY) || minOverlap),
    mtvX: minOverlap * minAxisX,
    mtvY: minOverlap * minAxisY,
  };
}

export function getWorldPadCenter(fp: KiCadFootprint, relX: number, relY: number) {
  const rad = (fp.rotation * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    x: fp.x + relX * cos - relY * sin,
    y: fp.y + relX * sin + relY * cos,
  };
}

export interface HarnessAuditResult {
  /** Local geometry checks do not establish native ERC, DRC, or manufacturing readiness. */
  passedLocalChecks: boolean;
  passedAllStages: boolean;
  pcbRevisionHash: string;
  totalErrors: number;
  totalWarnings: number;
  stageStatus: Record<string, 'VERIFIED_PASS' | 'FAILED_BLOCKING' | 'NOT_VERIFIED'>;
  violations: HarnessViolation[];
  metrics: {
    footprintCount: number;
    routedSegmentsCount: number;
    viaCount: number;
    unroutedNetsCount: number;
    courtyardOverlapsCount: number;
    silkViolationsCount: number;
    drcRoutingViolationsCount: number;
  };
}

/**
 * Deterministic PCB Harness Verification Engine.
 * Executes 2D OBB SAT geometric intersection math, typography audits, angle checks, and ratsnest checks.
 */
export function runDeterministicPcbHarness(board: KiCadBoardData, minClearanceMm = 0.12): HarnessAuditResult {
  const detected = computeRealBoardConnectivity(board, board.zones.map(zone => ({ ...zone,
    minX: Math.min(...zone.polygon.map(p => p.x)), maxX: Math.max(...zone.polygon.map(p => p.x)),
    minY: Math.min(...zone.polygon.map(p => p.y)), maxY: Math.max(...zone.polygon.map(p => p.y)),
  })));
  const suppliedNets = new Set(board.unroutedNets.map(net => net.netName));
  board = { ...board, unroutedNets: [...board.unroutedNets, ...detected.filter(net => !suppliedNets.has(net.netName))] };
  const violations: HarnessViolation[] = [];

  // 1. STAGE 03 CHECK: Courtyard Overlap 2D OBB Separating Axis Theorem (SAT) Math
  let courtyardOverlapsCount = 0;
  for (let i = 0; i < board.footprints.length; i++) {
    for (let j = i + 1; j < board.footprints.length; j++) {
      const fpA = board.footprints[i];
      const fpB = board.footprints[j];
      if (fpA.layer !== fpB.layer) continue;
      if (fpA.subsystem === 'Mechanical' || fpB.subsystem === 'Mechanical') continue;

      const obbA = getFootprintObb(fpA);
      const obbB = getFootprintObb(fpB);
      const sat = computeObbIntersection(obbA, obbB);
      const sev = sat.overlaps ? classifyFootprintCollision(fpA, fpB, sat.overlapX, sat.overlapY, Math.hypot(sat.mtvX, sat.mtvY)) : 'ignore';
      if (sat.overlaps && sev !== 'ignore') {
        if (sev === 'error') courtyardOverlapsCount++;
        const area = sat.overlapX * sat.overlapY;
        const midX = (fpA.x + fpB.x) / 2;
        const midY = (fpA.y + fpB.y) / 2;
        const shiftY = -(sat.overlapY + 0.35).toFixed(2);
        violations.push({
          id: `VIO_CRTYD_${fpA.ref}_${fpB.ref}`,
          stageId: 'STAGE_03',
          checkCode: 'CHK_03_COURTYARD_OVERLAP',
          severity: sev,
          category: 'courtyard_overlap',
          title: `Courtyard Overlap: ${fpA.ref} ∩ ${fpB.ref} (${area.toFixed(2)} mm²)`,
          description: `Footprint ${fpB.ref} (${fpB.value}) F.CrtYd intersects ${fpA.ref} (${fpA.value}) F.CrtYd by ${sat.overlapX.toFixed(2)}mm × ${sat.overlapY.toFixed(2)}mm.`,
          remediation: `Translate ${fpB.ref} by MTV (dx: 0.00mm, dy: ${shiftY}mm) and snap to 0.25mm grid.`,
          x: midX,
          y: midY,
          layer: 'F.CrtYd',
          affectedRefs: [fpA.ref, fpB.ref],
        });
      }
    }
  }

  // 2. STAGE 05 CHECK: Unrouted Ratsnest Nets
  for (const r of board.unroutedNets) {
    violations.push({
      id: `VIO_UNROUTED_${r.id}`,
      stageId: 'STAGE_05',
      checkCode: 'CHK_05_UNROUTED_NETS',
      severity: 'error',
      category: 'unconnected_items',
      title: `Unrouted Net [${r.netName}]: ${r.fromRef}.${r.fromPad} ↔ ${r.toRef}.${r.toPad}`,
      description: `Open ratsnest airwire of length ${Math.hypot(r.toX - r.fromX, r.toY - r.fromY).toFixed(2)}mm between ${r.fromRef} Pad ${r.fromPad} and ${r.toRef} Pad ${r.toPad}.`,
      remediation: `Route 0.25mm F.Cu segment from (${r.fromX.toFixed(2)}, ${r.fromY.toFixed(2)}) to (${r.toX.toFixed(2)}, ${r.toY.toFixed(2)}).`,
      x: (r.fromX + r.toX) / 2,
      y: (r.fromY + r.toY) / 2,
      layer: 'F.Cu',
      affectedRefs: [r.fromRef, r.toRef],
    });
  }

  // 3. STAGE 05 CHECK: Copper Clearance/Short & Exposed Acute Acid-Trap Detector
  let drcRoutingViolationsCount = board.unroutedNets.length;
  const copperViolations = checkCopperClearancesAndAcids(board, minClearanceMm);
  for (const cv of copperViolations) {
    if (cv.severity === 'error') drcRoutingViolationsCount++;
    violations.push(cv);
  }

  // 4. STAGE 06 CHECK: Silkscreen-Over-Exposed-Pad & Typography Rules
  let silkViolationsCount = 0;

  const exposedPads: Array<{ ref: string; padNum: string; x: number; y: number; w: number; h: number; side: 'F' | 'B' | 'ALL' }> = [];
  for (const fp of board.footprints) {
    for (const pad of fp.pads) {
      const side: 'F' | 'B' | 'ALL' =
        pad.type === 'thru_hole' ? 'ALL' : fp.layer === 'B.Cu' ? 'B' : 'F';
      const center = getWorldPadCenter(fp, pad.relX, pad.relY);
      const padWorldDeg = pad.rotation !== undefined ? -pad.rotation : fp.rotation;
      const rad = (padWorldDeg * Math.PI) / 180;
      const cos = Math.abs(Math.cos(rad));
      const sin = Math.abs(Math.sin(rad));
      exposedPads.push({
        ref: fp.ref,
        padNum: pad.number,
        x: center.x,
        y: center.y,
        w: pad.width * cos + pad.height * sin,
        h: pad.width * sin + pad.height * cos,
        side,
      });
    }

    if (fp.polarized && !fp.hasPolarityMark) {
      silkViolationsCount++;
      violations.push({
        id: `VIO_POLARITY_${fp.ref}`,
        stageId: 'STAGE_06',
        checkCode: 'CHK_06_POLARITY_PRESENT',
        severity: 'error',
        category: 'silk_typography',
        title: `Missing Pin-1 / Polarity Marker on ${fp.ref} (${fp.value})`,
        description: `Polarized IC/Component ${fp.ref} (${fp.packageType}) has no visible F.SilkS Pin-1 indicator outside its body perimeter.`,
        remediation: `Add a 0.50mm solid F.SilkS Pin-1 indicator dot adjacent to ${fp.ref} Pad 1.`,
        x: fp.x - fp.bodyWidth / 2,
        y: fp.y - fp.bodyLength / 2,
        layer: 'F.SilkS',
        affectedRefs: [fp.ref],
      });
    }
  }

  for (const txt of board.silkTexts) {
    if (txt.height < 0.8 || txt.thickness < 0.12) {
      const isHardFail = txt.height < 0.5 || txt.thickness < 0.08;
      if (isHardFail) silkViolationsCount++;
      violations.push({
        id: `VIO_FONT_MIN_${txt.id}`,
        stageId: 'STAGE_06',
        checkCode: 'CHK_06_FONT_MINIMA',
        severity: isHardFail ? 'error' : 'warning',
        category: 'silk_typography',
        title: `Sub-Manufacturable Silkscreen Font on "${txt.text}" (H=${txt.height}mm, T=${txt.thickness}mm)`,
        description: `Text "${txt.text}" on ${txt.layer} has height ${txt.height}mm (rec >=0.80mm) and stroke thickness ${txt.thickness}mm (rec >=0.12mm).`,
        remediation: `Update (font (size 0.95 0.95) (thickness 0.15)) on "${txt.text}".`,
        x: txt.x,
        y: txt.y,
        layer: txt.layer,
        affectedRefs: txt.parentRef ? [txt.parentRef] : [txt.text],
      });
    }

    const normRot = ((txt.rotation % 360) + 360) % 360;
    if (txt.layer === 'F.SilkS' && normRot !== 0 && normRot !== 90) {
      silkViolationsCount++;
      violations.push({
        id: `VIO_TEXT_ROT_${txt.id}`,
        stageId: 'STAGE_06',
        checkCode: 'CHK_06_TEXT_ORIENTATION',
        severity: 'warning',
        category: 'silk_orientation',
        title: `Non-Standard Reading Orientation (${normRot}°) on Silkscreen Text "${txt.text}"`,
        description: `Text "${txt.text}" is rotated at ${normRot}° (upside-down). Stage 06 rules enforce max 2 reading directions (0° or 90°).`,
        remediation: `Rotate "${txt.text}" to 0° or 90°.`,
        x: txt.x,
        y: txt.y,
        layer: txt.layer,
        affectedRefs: txt.parentRef ? [txt.parentRef] : [txt.text],
      });
    }

    if (txt.layer === 'F.SilkS' || txt.layer === 'B.SilkS') {
      const textSide: 'F' | 'B' = txt.layer === 'B.SilkS' ? 'B' : 'F';
      const approxTextW = Math.max(0.5, txt.text.length * txt.width * 0.55);
      const approxTextH = Math.max(0.4, txt.height * 0.75);
      const isVertTxt = Math.abs((((txt.rotation || 0) % 180) + 180) % 180 - 90) < 45;
      const bw = isVertTxt ? approxTextH : approxTextW;
      const bh = isVertTxt ? approxTextW : approxTextH;
      const tMinX = txt.x - bw / 2;
      const tMaxX = txt.x + bw / 2;
      const tMinY = txt.y - bh / 2;
      const tMaxY = txt.y + bh / 2;

      for (const pad of exposedPads) {
        if (pad.side !== 'ALL' && pad.side !== textSide) continue;
        const ox = Math.min(tMaxX, pad.x + pad.w / 2) - Math.max(tMinX, pad.x - pad.w / 2);
        const oy = Math.min(tMaxY, pad.y + pad.h / 2) - Math.max(tMinY, pad.y - pad.h / 2);
        if (ox > 0.18 && oy > 0.18 && Math.hypot(txt.x - pad.x, txt.y - pad.y) < Math.max(pad.w, pad.h) * 0.55) {
          silkViolationsCount++;
          violations.push({
            id: `VIO_SILK_PAD_${txt.id}_${pad.ref}_${pad.padNum}`,
            stageId: 'STAGE_06',
            checkCode: 'CHK_06_SILK_OVER_PAD',
            severity: 'error',
            category: 'silk_over_copper',
            title: `Silkscreen Text "${txt.text}" Overlaps Exposed Solder Pad ${pad.ref}.${pad.padNum}`,
            description: `${txt.layer} text "${txt.text}" collides with solder mask opening of ${pad.ref} Pad ${pad.padNum} at (${pad.x.toFixed(2)}, ${pad.y.toFixed(2)}).`,
            remediation: `Move "${txt.text}" outside ${pad.ref} courtyard to (${(pad.x - 0.3).toFixed(2)}, ${(pad.y + 1.7).toFixed(2)}).`,
            x: pad.x,
            y: pad.y,
            layer: txt.layer,
            affectedRefs: [pad.ref],
          });
        }
      }
    }
  }

  const totalErrors = violations.filter((v) => v.severity === 'error').length;
  const totalWarnings = violations.filter((v) => v.severity === 'warning').length;
  const passedLocalChecks = totalErrors === 0;
  // This synchronous preflight executes no KiCad ERC/DRC or export checks.
  const passedAllStages = false;
  let digest = 2166136261;
  const boardContent = JSON.stringify(board);
  for (let i = 0; i < boardContent.length; i++) {
    digest = Math.imul(digest ^ boardContent.charCodeAt(i), 16777619) >>> 0;
  }

  const stageStatus: HarnessAuditResult['stageStatus'] = {
    STAGE_01: 'NOT_VERIFIED',
    STAGE_02: 'NOT_VERIFIED',
    STAGE_03: courtyardOverlapsCount === 0 ? 'VERIFIED_PASS' : 'FAILED_BLOCKING',
    STAGE_04: 'NOT_VERIFIED',
    STAGE_05: drcRoutingViolationsCount === 0 ? 'NOT_VERIFIED' : 'FAILED_BLOCKING',
    STAGE_06: silkViolationsCount === 0 ? 'VERIFIED_PASS' : 'FAILED_BLOCKING',
    STAGE_07: passedLocalChecks ? 'NOT_VERIFIED' : 'FAILED_BLOCKING',
    STAGE_08: passedLocalChecks ? 'NOT_VERIFIED' : 'FAILED_BLOCKING',
  };

  return {
    passedLocalChecks,
    passedAllStages,
    // Change detector only; never present a noncryptographic digest as SHA-256.
    pcbRevisionHash: `fnv1a32:${digest.toString(16).padStart(8, '0')}`,
    totalErrors,
    totalWarnings,
    stageStatus,
    violations,
    metrics: {
      footprintCount: board.footprints.length,
      routedSegmentsCount: board.tracks.reduce((acc, t) => acc + Math.max(0, t.points.length - 1), 0),
      viaCount: board.vias.length,
      unroutedNetsCount: board.unroutedNets.length,
      courtyardOverlapsCount,
      silkViolationsCount,
      drcRoutingViolationsCount,
    },
  };
}

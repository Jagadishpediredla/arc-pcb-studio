import { KiCadBoardData, KiCadFootprint, KiCadSilkText, SExprLintDiagnostic } from './types';

export interface Pin1PolarityMark {
  ref: string;
  layer: 'F.SilkS' | 'B.SilkS';
  x: number;
  y: number;
}

export interface SilkscreenAutoReport {
  totalLabels: number;
  portCalloutsAdded: number;
  pin1Markers: Pin1PolarityMark[];
  readableOrientationPct: number;
  bottomMirroredPct: number;
  silkOverPadCount: number;
  silkOverSilkCount: number;
  silkOutsideBoardCount: number;
}

export interface Mechanical3dAuditReport {
  maxTopHeightMm: number;
  maxBottomHeightMm: number;
  boardThicknessMm: number;
  totalStackupHeightMm: number;
  withinEnclosureLimit: boolean;
  body3dCollisions: number;
  thtProtrusionCollisions: number;
  modelCoveragePct: number;
  tallestTopRef: string;
  tallestBottomRef: string;
}

interface Box2D {
  x1: number; y1: number; x2: number; y2: number;
}

function overlaps(a: Box2D, b: Box2D, margin = 0): boolean {
  return Math.min(a.x2 + margin, b.x2) - Math.max(a.x1 - margin, b.x1) > 0 &&
    Math.min(a.y2 + margin, b.y2) - Math.max(a.y1 - margin, b.y1) > 0;
}

function overlapDims(a: Box2D, b: Box2D): [number, number] {
  return [
    Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1),
    Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1),
  ];
}

function silkTextBox(cx: number, cy: number, text: string, fontW: number, fontH: number, rotDeg: number): Box2D {
  const rawW = Math.max(0.95, text.length * fontW * 0.98 + 0.28);
  const rawH = Math.max(0.75, fontH * 1.48 + 0.24);
  const isVert = Math.abs((((rotDeg % 180) + 180) % 180) - 90) < 45;
  const hw = (isVert ? rawH : rawW) * 0.5;
  const hh = (isVert ? rawW : rawH) * 0.5;
  return { x1: cx - hw, y1: cy - hh, x2: cx + hw, y2: cy + hh };
}

export function estimateFootprintHeightMm(fp: KiCadFootprint): number {
  const lib = (fp.footprintLibrary || '').toUpperCase();
  const r = fp.ref.toUpperCase();
  if (lib.includes('USB_C') || lib.includes('USBC')) return 3.25;
  if (lib.includes('USB_MICRO') || lib.includes('USB_MINI')) return 3.0;
  if (lib.includes('PINHEADER') || lib.includes('PINSOCKET') || lib.includes('BARRELJACK')) return 8.5;
  if (lib.includes('JST') || lib.includes('TERMINALBLOCK')) return 6.2;
  if (lib.includes('DIP-') || lib.includes('DIP_')) return 4.5;
  if (lib.includes('CP_RADIAL') || lib.includes('ELECTROLYTIC')) return 7.5;
  if (lib.includes('SW_PUSH') || lib.includes('TACTILE')) return 4.3;
  if (lib.includes('SOT-223') || lib.includes('DPAK')) return 1.8;
  if (lib.includes('SOIC') || lib.includes('TSSOP') || lib.includes('LQFP')) return 1.6;
  if (lib.includes('QFN') || lib.includes('DFN')) return 0.9;
  if (lib.includes('SOT-23') || lib.includes('SC-70')) return 1.1;
  if (lib.includes('0402')) return 0.45;
  if (lib.includes('0603')) return 0.65;
  if (lib.includes('0805')) return 0.95;
  if (lib.includes('1206')) return 1.25;
  if (lib.includes('CRYSTAL') || r.startsWith('Y')) return 1.2;
  if (r.startsWith('J') || r.startsWith('P')) return 6.5;
  if (r.startsWith('U')) return 1.65;
  return 1.1;
}

function inferConnectorPortLabel(fp: KiCadFootprint): string | null {
  if (!/^(J|P|CON)\d/i.test(fp.ref)) return null;
  const hay = `${fp.value} ${fp.footprintLibrary} ${fp.pads.map((p) => p.netName).join(' ')}`.toUpperCase();
  if (hay.includes('USB')) return 'USB';
  if (hay.includes('SWD') || hay.includes('SWDIO')) return 'SWD';
  if (hay.includes('SPI') || hay.includes('MOSI')) return 'SPI';
  if (hay.includes('I2C') || hay.includes('SDA')) return 'I2C';
  if (hay.includes('UART') || hay.includes('TXD')) return 'UART';
  if (hay.includes('ISP') || hay.includes('ICSP')) return 'ISP';
  if (hay.includes('5V') || hay.includes('VIN') || hay.includes('PWR')) return 'PWR';
  return 'IO';
}

/**
 * Stage 5 Production Auto-Silkscreen Engine:
 * - Density-first obstacle avoidance (pads, vias, sibling silk, board edge, bodies)
 * - 100% readable 0/90 deg orientation & mandatory B.SilkS mirroring
 * - Automatic connector port callouts & Pin-1 polarity markers
 */
export function autoPlaceProductionSilkscreen(
  board: KiCadBoardData
): { board: KiCadBoardData; report: SilkscreenAutoReport } {
  const dense = board.footprints.length >= 12;
  const fontSize = dense ? 0.85 : 1.0;
  const thickness = 0.15;
  const bw = board.widthMm;
  const bh = board.heightMm;

  const padBoxes: Array<{ box: Box2D; side: string }> = [];
  const fpBoxes: Array<{ ref: string; box: Box2D; side: string }> = [];
  const viaBoxes: Box2D[] = board.vias.map((v) => ({
    x1: v.x - v.size * 0.5, y1: v.y - v.size * 0.5, x2: v.x + v.size * 0.5, y2: v.y + v.size * 0.5,
  }));

  for (const fp of board.footprints) {
    const rad = (fp.rotation * Math.PI) / 180;
    const cos = Math.cos(rad), sin = Math.sin(rad);
    const ac = Math.abs(cos), as = Math.abs(sin);
    let minX = fp.x - (fp.bodyWidth * ac + fp.bodyLength * as) * 0.5;
    let maxX = fp.x + (fp.bodyWidth * ac + fp.bodyLength * as) * 0.5;
    let minY = fp.y - (fp.bodyWidth * as + fp.bodyLength * ac) * 0.5;
    let maxY = fp.y + (fp.bodyWidth * as + fp.bodyLength * ac) * 0.5;
    for (const p of fp.pads) {
      const wx = fp.x + p.relX * cos - p.relY * sin;
      const wy = fp.y + p.relX * sin + p.relY * cos;
      const pr = ((p.rotation ?? -fp.rotation) * Math.PI) / 180;
      const pc = Math.abs(Math.cos(pr)), ps = Math.abs(Math.sin(pr));
      const hw = (p.width * pc + p.height * ps) * 0.5;
      const hh = (p.width * ps + p.height * pc) * 0.5;
      minX = Math.min(minX, wx - hw); maxX = Math.max(maxX, wx + hw);
      minY = Math.min(minY, wy - hh); maxY = Math.max(maxY, wy + hh);
      if (p.type !== 'np_thru_hole') {
        padBoxes.push({
          box: { x1: wx - hw, y1: wy - hh, x2: wx + hw, y2: wy + hh },
          side: p.type === 'thru_hole' ? 'BOTH' : fp.layer,
        });
      }
    }
    fpBoxes.push({ ref: fp.ref, box: { x1: minX, y1: minY, x2: maxX, y2: maxY }, side: fp.layer });
  }

  const placed: Array<{ box: Box2D; layer: 'F.SilkS' | 'B.SilkS' }> = [];
  const texts: KiCadSilkText[] = [];
  const pin1Markers: Pin1PolarityMark[] = [];
  let portCalloutsAdded = 0;

  const findBestSpot = (
    cx0: number, cy0: number, fbox: Box2D, label: string,
    silkLayer: 'F.SilkS' | 'B.SilkS', targetSide: string, fSize: number, parentRef?: string
  ): { x: number; y: number; rot: number; score: number; box: Box2D } => {
    let best: { x: number; y: number; rot: number; score: number; box: Box2D } | null = null;
    for (const off of [0.5, 0.9, 1.4, 2.0, 2.7, 3.5, 4.4]) {
      for (const rot of [0, 90]) {
        const b0 = silkTextBox(0, 0, label, fSize, fSize, rot);
        const hw = (b0.x2 - b0.x1) * 0.5;
        const hh = (b0.y2 - b0.y1) * 0.5;
        const cands: Array<[number, number, number]> = [
          [cx0, fbox.y1 - hh - off, off],
          [cx0, fbox.y2 + hh + off, off + 0.04],
          [fbox.x2 + hw + off, cy0, off + 0.08],
          [fbox.x1 - hw - off, cy0, off + 0.12],
          [fbox.x2 + hw + off, fbox.y1 - hh - off * 0.5, off + 0.3],
          [fbox.x1 - hw - off, fbox.y1 - hh - off * 0.5, off + 0.35],
          [fbox.x2 + hw + off, fbox.y2 + hh + off * 0.5, off + 0.4],
          [fbox.x1 - hw - off, fbox.y2 + hh + off * 0.5, off + 0.45],
        ];
        for (const [cx, cy, baseD] of cands) {
          const box = silkTextBox(cx, cy, label, fSize, fSize, rot);
          let score = baseD + (rot === 90 ? 0.25 : 0);
          if (box.x1 < 0.25 || box.x2 > bw - 0.25 || box.y1 < 0.25 || box.y2 > bh - 0.25) score += 2000;
          if (padBoxes.some((pb) => (pb.side === 'BOTH' || pb.side === targetSide) && overlaps(box, pb.box, 0.22))) score += 5000;
          if (viaBoxes.some((vb) => overlaps(box, vb, 0.15))) score += 800;
          if (placed.some((sb) => sb.layer === silkLayer && overlaps(box, sb.box, 0.18))) score += 3000;
          for (const fb of fpBoxes) {
            if (fb.side === targetSide && overlaps(box, fb.box, 0)) score += fb.ref === parentRef ? 20 : 35;
          }
          if (!best || score < best.score) best = { x: cx, y: cy, rot, score, box };
        }
      }
    }
    return best!;
  };

  board.footprints.forEach((fp, idx) => {
    if (fp.subsystem === 'Mechanical' || !fp.ref || fp.ref === 'REF**') return;
    const isBot = fp.layer === 'B.Cu';
    const silkLayer: 'F.SilkS' | 'B.SilkS' = isBot ? 'B.SilkS' : 'F.SilkS';
    const targetSide = isBot ? 'B.Cu' : 'F.Cu';
    const fbox = fpBoxes[idx].box;
    const spot = findBestSpot(fp.x, fp.y, fbox, fp.ref, silkLayer, targetSide, fontSize, fp.ref);

    placed.push({ box: spot.box, layer: silkLayer });
    texts.push({
      id: `silk_auto_${idx}_${fp.ref}`,
      text: fp.ref,
      category: 'reference',
      layer: silkLayer,
      x: Number(spot.x.toFixed(2)),
      y: Number(spot.y.toFixed(2)),
      rotation: spot.rot,
      height: fontSize,
      width: fontSize,
      thickness,
      mirrored: isBot,
      parentRef: fp.ref,
    });

    // Connector functional port callout if clean collision-free site exists
    const portTag = inferConnectorPortLabel(fp);
    if (portTag) {
      const portSpot = findBestSpot(fp.x, fp.y, fbox, portTag, silkLayer, targetSide, 0.8, fp.ref);
      if (portSpot.score < 500) {
        portCalloutsAdded++;
        placed.push({ box: portSpot.box, layer: silkLayer });
        texts.push({
          id: `silk_port_${idx}_${portTag}`,
          text: portTag,
          category: 'board_label',
          layer: silkLayer,
          x: Number(portSpot.x.toFixed(2)),
          y: Number(portSpot.y.toFixed(2)),
          rotation: portSpot.rot,
          height: 0.8,
          width: 0.8,
          thickness,
          mirrored: isBot,
        });
      }
    }

    // Pin-1 polarity marker for ICs, diodes, and connectors
    if (/^[UDJ]\d/i.test(fp.ref)) {
      const p1 = fp.pads.find((p) => p.number === '1' || /^A1$|^K$/i.test(p.number));
      if (p1) {
        const rad = (fp.rotation * Math.PI) / 180;
        const wx = fp.x + p1.relX * Math.cos(rad) - p1.relY * Math.sin(rad);
        const wy = fp.y + p1.relX * Math.sin(rad) + p1.relY * Math.cos(rad);
        const dx = wx - fp.x, dy = wy - fp.y, n = Math.max(0.1, Math.hypot(dx, dy));
        pin1Markers.push({
          ref: fp.ref,
          layer: silkLayer,
          x: Number((wx + (dx / n) * 0.85).toFixed(2)),
          y: Number((wy + (dy / n) * 0.85).toFixed(2)),
        });
      }
    }
  });

  // Audit produced silkscreen cleanly
  const auditDiags: SExprLintDiagnostic[] = [];
  const nextBoard: KiCadBoardData = { ...board, silkTexts: texts };
  lintSilkscreenProductionRules(nextBoard, auditDiags);
  const readableOk = texts.filter((t) => Math.abs(t.rotation) < 1 || Math.abs(t.rotation - 90) < 1).length;
  const botTexts = texts.filter((t) => t.layer === 'B.SilkS');
  const botMirrored = botTexts.filter((t) => t.mirrored).length;
  let silkOverPadCount = 0;
  for (const t of texts) {
    const tSide = t.layer === 'F.SilkS' ? 'F.Cu' : 'B.Cu';
    const tb = silkTextBox(t.x, t.y, t.text, t.width, t.height, t.rotation);
    if (padBoxes.some((pb) => (pb.side === 'BOTH' || pb.side === tSide) && overlaps(tb, pb.box, 0.05))) {
      silkOverPadCount++;
    }
  }

  return {
    board: nextBoard,
    report: {
      totalLabels: texts.length,
      portCalloutsAdded,
      pin1Markers,
      readableOrientationPct: texts.length ? Number(((readableOk / texts.length) * 100).toFixed(1)) : 100,
      bottomMirroredPct: botTexts.length ? Number(((botMirrored / botTexts.length) * 100).toFixed(1)) : 100,
      silkOverPadCount,
      silkOverSilkCount: auditDiags.filter((d) => d.ruleId === 'LINT_017_SILK_OVER_SILK').length,
      silkOutsideBoardCount: auditDiags.filter((d) => d.ruleId === 'LINT_018_SILK_OUTSIDE_BOARD').length,
    },
  };
}

/**
 * Production Silkscreen Linters:
 * - LINT_017_SILK_OVER_SILK
 * - LINT_018_SILK_OUTSIDE_BOARD
 * - LINT_019_SILK_UNREADABLE_ORIENTATION
 */
export function lintSilkscreenProductionRules(
  board: KiCadBoardData,
  diagnostics: SExprLintDiagnostic[]
): void {
  const visible = board.silkTexts.filter((t) => t.layer === 'F.SilkS' || t.layer === 'B.SilkS');
  const boxes = visible.map((t) => ({
    t,
    box: silkTextBox(t.x, t.y, t.text, t.width || 1, t.height || 1, t.rotation || 0),
  }));

  let oobHits = 0;
  let orientHits = 0;
  for (const { t, box } of boxes) {
    if (board.widthMm > 5 && board.heightMm > 5 && oobHits < 10) {
      if (box.x1 < 0.05 || box.x2 > board.widthMm - 0.05 || box.y1 < 0.05 || box.y2 > board.heightMm - 0.05) {
        oobHits++;
        diagnostics.push({
          ruleId: 'LINT_018_SILK_OUTSIDE_BOARD',
          severity: 'warning',
          stageId: 'STAGE_06',
          line: 1,
          astPath: `(silk "${t.text}" on ${t.layer})`,
          title: `Silkscreen "${t.text}" Extends Outside Board Edge`,
          message: `Label "${t.text}" at (${t.x.toFixed(2)}, ${t.y.toFixed(2)}) clips or overhangs Edge.Cuts (${board.widthMm}x${board.heightMm}mm).`,
          badSnippet: `(at ${t.x.toFixed(2)} ${t.y.toFixed(2)} ${t.rotation})`,
          suggestedSExprFix: `Move "${t.text}" >= 0.30mm inside Edge.Cuts perimeter.`,
          x: t.x, y: t.y,
        });
      }
    }
    const normRot = ((t.rotation % 360) + 360) % 360;
    const isReadable = Math.abs(normRot) < 1.5 || Math.abs(normRot - 90) < 1.5 || Math.abs(normRot - 360) < 1.5;
    if ((!isReadable || (t.layer === 'B.SilkS' && !t.mirrored)) && orientHits < 10) {
      orientHits++;
      diagnostics.push({
        ruleId: 'LINT_019_SILK_UNREADABLE_ORIENTATION',
        severity: 'warning',
        stageId: 'STAGE_06',
        line: 1,
        astPath: `(silk "${t.text}" on ${t.layer})`,
        title: `Silkscreen "${t.text}" Orientation/Mirror Issue (${normRot.toFixed(0)}deg, mirrored=${t.mirrored})`,
        message: `Production silkscreen must use 0/90deg readable orientation and B.SilkS must include (justify mirror).`,
        badSnippet: `(at ${t.x.toFixed(2)} ${t.y.toFixed(2)} ${t.rotation})`,
        suggestedSExprFix: `Snap rotation to 0 or 90 deg and enforce (justify mirror) on B.SilkS.`,
        x: t.x, y: t.y,
      });
    }
  }

  let ovHits = 0;
  for (let i = 0; i < boxes.length && ovHits < 12; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      if (boxes[i].t.layer !== boxes[j].t.layer) continue;
      const [ox, oy] = overlapDims(boxes[i].box, boxes[j].box);
      if (ox > 0.12 && oy > 0.12) {
        ovHits++;
        diagnostics.push({
          ruleId: 'LINT_017_SILK_OVER_SILK',
          severity: 'warning',
          stageId: 'STAGE_06',
          line: 1,
          astPath: `(silk "${boxes[i].t.text}" ∩ "${boxes[j].t.text}")`,
          title: `Silkscreen "${boxes[i].t.text}" Overlaps "${boxes[j].t.text}" (${boxes[i].t.layer})`,
          message: `Overlapping silkscreen labels on ${boxes[i].t.layer} (${ox.toFixed(2)}x${oy.toFixed(2)}mm overlap).`,
          badSnippet: `(silk "${boxes[i].t.text}" ∩ "${boxes[j].t.text}")`,
          suggestedSExprFix: `Run autoPlaceProductionSilkscreen to separate overlapping labels.`,
          x: boxes[i].t.x, y: boxes[i].t.y,
        });
        break;
      }
    }
  }
}

/** Stage 5 3D Mechanical Height, Body Collision, THT Protrusion & STEP Model Readiness Gate. */
export function audit3dMechanicalClearance(
  board: KiCadBoardData,
  maxEnclosureHeightMm?: number
): Mechanical3dAuditReport {
  let maxTop = 0, maxBot = 0;
  let tallestTop = '', tallestBot = '';
  let body3dCollisions = 0, thtProtrusionCollisions = 0;
  let withModel = 0;

  const boxes = board.footprints.map((fp) => {
    const h = estimateFootprintHeightMm(fp);
    if (fp.layer === 'B.Cu') {
      if (h > maxBot) { maxBot = h; tallestBot = fp.ref; }
    } else if (h > maxTop) {
      maxTop = h; tallestTop = fp.ref;
    }
    if (fp.footprintLibrary && fp.footprintLibrary.trim().length > 0) withModel++;
    const rad = (fp.rotation * Math.PI) / 180;
    const ac = Math.abs(Math.cos(rad)), as = Math.abs(Math.sin(rad));
    const hw = (fp.bodyWidth * ac + fp.bodyLength * as) * 0.5;
    const hh = (fp.bodyWidth * as + fp.bodyLength * ac) * 0.5;
    return {
      ref: fp.ref,
      layer: fp.layer,
      isTht: fp.pads.some((p) => p.type === 'thru_hole'),
      box: { x1: fp.x - hw, y1: fp.y - hh, x2: fp.x + hw, y2: fp.y + hh },
    };
  });

  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const [ox, oy] = overlapDims(boxes[i].box, boxes[j].box);
      if (ox > 0.05 && oy > 0.05) {
        if (boxes[i].layer === boxes[j].layer) body3dCollisions++;
        else if (boxes[i].isTht || boxes[j].isTht) thtProtrusionCollisions++;
      }
    }
  }

  const pcbT = board.thicknessMm || 1.6;
  const totalZ = Number((maxTop + pcbT + maxBot).toFixed(2));
  return {
    maxTopHeightMm: Number(maxTop.toFixed(2)),
    maxBottomHeightMm: Number(maxBot.toFixed(2)),
    boardThicknessMm: pcbT,
    totalStackupHeightMm: totalZ,
    withinEnclosureLimit: maxEnclosureHeightMm === undefined ? true : totalZ <= maxEnclosureHeightMm,
    body3dCollisions,
    thtProtrusionCollisions,
    modelCoveragePct: board.footprints.length ? Number(((withModel / board.footprints.length) * 100).toFixed(1)) : 100,
    tallestTopRef: tallestTop,
    tallestBottomRef: tallestBot,
  };
}

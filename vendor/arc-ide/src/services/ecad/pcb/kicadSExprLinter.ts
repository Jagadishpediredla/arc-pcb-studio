import { collectTeardropFlankKeys, lintCrossNetCopperClearance, pointToPadDist, segKey } from './kicadSExprCopperLinter';
import { lintSilkscreenProductionRules } from './silkscreenAutoEngine';
import {
  findAllChildren,
  findChild,
  isList,
  num,
  SExpr,
  str,
  tokenizeAndParseSExpr,
} from './sexprTokenizer';
import { parseKiCadPcbSExpr } from './kicadSExprParser';
import { computeObbIntersection, getFootprintObb, getWorldPadCenter } from './pcbHarnessEngine';
import { classifyFootprintCollision } from './pcbConnectivityAndClearance';

export interface SExprLintDiagnostic {
  ruleId: string;
  severity: 'error' | 'warning' | 'suggestion';
  stageId: string;
  line: number;
  astPath: string;
  title: string;
  message: string;
  badSnippet: string;
  suggestedSExprFix: string;
  x?: number;
  y?: number;
}

export interface SExprLintReport {
  fileName: string;
  validSyntax: boolean;
  errorCount: number;
  warningCount: number;
  suggestionCount: number;
  scoreOutOf100: number;
  diagnostics: SExprLintDiagnostic[];
}

function findLineNumber(rawSource: string, needle: string): number {
  if (!needle) return 1;
  const idx = rawSource.indexOf(needle);
  if (idx < 0) return 1;
  let line = 1;
  for (let i = 0; i < idx; i++) {
    if (rawSource.charCodeAt(i) === 10) line++;
  }
  return line;
}

/**
 * Top-Class KiCad S-Expression Linter & Raw Python/AI Edit Guardrail.
 * Inspects both raw `.kicad_pcb` source text/AST AND hydrated 2D geometry to catch
 * syntax errors, Python script layer-flip bugs, orphan nets, float precision noise,
 * unsnapped track endpoints, and DRC/DFM violations with exact S-expression fixes.
 */
export function runKiCadSExprLinter(
  rawSource: string,
  fileName = 'board.kicad_pcb'
): SExprLintReport {
  const diagnostics: SExprLintDiagnostic[] = [];

  // 1. LINT_001: Check balanced parentheses with exact line & column tracking
  let depth = 0;
  let inQuotes = false;
  let lineNum = 1;
  let lastOpenLine = 1;
  for (let i = 0; i < rawSource.length; i++) {
    const ch = rawSource[i];
    if (ch === '\n') lineNum++;
    if (ch === '"' && rawSource[i - 1] !== '\\') {
      inQuotes = !inQuotes;
    } else if (!inQuotes) {
      if (ch === '(') {
        depth++;
        lastOpenLine = lineNum;
      } else if (ch === ')') {
        depth--;
        if (depth < 0) {
          diagnostics.push({
            ruleId: 'LINT_001_PAREN_BALANCE', severity: 'error', stageId: 'STAGE_01', line: lineNum, astPath: '(kicad_pcb)',
            title: 'Unexpected Closing Parenthesis ")" in Raw S-Expression',
            message: `Extra closing parenthesis ")" at line ${lineNum} breaks S-expression tree balance.`,
            badSnippet: ')',
            suggestedSExprFix: 'Remove stray ")" or close preceding node properly.',
          });
          depth = 0;
        }
      }
    }
  }
  if (depth > 0) {
    diagnostics.push({
      ruleId: 'LINT_001_PAREN_BALANCE', severity: 'error', stageId: 'STAGE_01', line: lastOpenLine, astPath: '(kicad_pcb)',
      title: `Unclosed S-Expression Node (${depth} missing ")")`,
      message: `Raw file edit left ${depth} unclosed "(" starting near line ${lastOpenLine}.`,
      badSnippet: '(kicad_pcb ...',
      suggestedSExprFix: ')'.repeat(depth),
    });
  }

  // 2. LINT_005: Check IEEE-754 floating-point precision artifacts from raw Python math
  const floatNoiseMatch = rawSource.match(/\b\d+\.\d{7,}\b/);
  if (floatNoiseMatch) {
    const badFloat = floatNoiseMatch[0];
    const cleanFloat = Number(parseFloat(badFloat).toFixed(4));
    diagnostics.push({
      ruleId: 'LINT_005_FLOAT_ARTIFACTS', severity: 'suggestion', stageId: 'STAGE_01', line: findLineNumber(rawSource, badFloat), astPath: '(kicad_pcb -> coordinate)',
      title: `IEEE-754 Float Precision Artifact (${badFloat})`,
      message: `Coordinate "${badFloat}" has >6 decimal places (typical of unrounded Python float math). KiCad uses nanometer/micrometer precision.`,
      badSnippet: badFloat,
      suggestedSExprFix: `${cleanFloat}`,
    });
  }

  // Parse AST for structural & semantic linting
  const roots = tokenizeAndParseSExpr(rawSource);
  const pcbRoot = roots.find((n): n is SExpr[] => isList(n, 'kicad_pcb')) || [];

  if (!rawSource.trimStart().startsWith('(kicad_pcb') || pcbRoot.length === 0) {
    diagnostics.push({
      ruleId: 'LINT_002_ROOT_HEADER', severity: 'error', stageId: 'STAGE_01', line: 1, astPath: '(kicad_pcb)',
      title: 'Missing or Invalid (kicad_pcb ...) Root S-Expression Header',
      message: 'Valid KiCad PCB files must open with (kicad_pcb (version 20240108) ...).',
      badSnippet: rawSource.slice(0, 48),
      suggestedSExprFix: '(kicad_pcb (version 20240108) (generator "arc_ide_pcb_orchestrator")',
    });
  }

  const declaredNets = new Set<number>([0]);
  const seenRefs = new Map<string, number>();

  for (let i = 1; i < pcbRoot.length; i++) {
    const node = pcbRoot[i];
    if (!Array.isArray(node) || node.length === 0) continue;
    const tag = str(node[0]);

    if (tag === 'net') {
      declaredNets.add(Math.round(num(node[1], 0)));
    } else if (tag === 'footprint' || tag === 'module') {
      const fpid = str(node[1], 'Footprint');
      const lNode = findChild(node, 'layer');
      const fpLayer = lNode ? str(lNode[1], 'F.Cu') : 'F.Cu';

      let ref = '';
      for (const prop of findAllChildren(node, 'property')) {
        if (str(prop[1]) === 'Reference') ref = str(prop[2]);
      }
      if (!ref) {
        for (const txt of findAllChildren(node, 'fp_text')) {
          if (str(txt[1]) === 'reference') ref = str(txt[2]);
        }
      }

      const padNodes = findAllChildren(node, 'pad');
      const isGraphicRef = padNodes.length === 0 || ref.toLowerCase() === 'svg2mod' || ref.startsWith('G*');
      if (!isGraphicRef && ref && !ref.endsWith('*') && ref !== 'REF**' && ref !== 'U?') {
        if (seenRefs.has(ref)) {
          diagnostics.push({
            ruleId: 'LINT_003_DUPLICATE_REFDES', severity: 'error', stageId: 'STAGE_01', line: findLineNumber(rawSource, `"${ref}"`), astPath: `(footprint "${fpid}" -> Reference "${ref}")`,
            title: `Duplicate Component Reference Designator "${ref}"`,
            message: `Reference "${ref}" appears multiple times in .kicad_pcb (often caused by copy-pasting footprint blocks in Python).`,
            badSnippet: `(property "Reference" "${ref}")`,
            suggestedSExprFix: `(property "Reference" "${ref}_DUP_FIX")`,
          });
        } else {
          seenRefs.set(ref, 1);
        }
      }

      // LINT_007: Check B.SilkS mirror flag
      for (const txt of [
        ...findAllChildren(node, 'fp_text'),
        ...findAllChildren(node, 'property'),
      ]) {
        const tl = findChild(txt, 'layer');
        if (tl && (str(tl[1]) === 'B.SilkS' || str(tl[1]) === 'B.Silkscreen')) {
          const eff = findChild(txt, 'effects');
          const just = eff ? findChild(eff, 'justify') : undefined;
          const isMirrored = just && just.some((x) => str(x) === 'mirror');
          if (!isMirrored) {
            diagnostics.push({
              ruleId: 'LINT_007_BOT_SILK_MIRROR', severity: 'warning', stageId: 'STAGE_06', line: findLineNumber(rawSource, `"${ref}"`), astPath: `(footprint "${ref}" -> B.SilkS)`,
              title: `Unmirrored Bottom Silkscreen Text on ${ref}`,
              message: `Bottom-side text on B.SilkS for ${ref} is missing (justify mirror) and will print backwards in Gerber output.`,
              badSnippet: `(layer "B.SilkS") (effects (font (size 1 1)))`,
              suggestedSExprFix: `(layer "B.SilkS") (effects (font (size 1 1) (thickness 0.15)) (justify mirror))`,
            });
            break;
          }
        }
      }

      // LINT_008: Pad layer vs Footprint layer side mismatch & LINT_004 orphan net on pad
      for (const pad of findAllChildren(node, 'pad')) {
        const padNum = str(pad[1], '1');
        const padType = str(pad[2], 'smd');
        const layersNode = findChild(pad, 'layers');
        const netNode = findChild(pad, 'net');
        if (netNode && netNode[1] !== undefined && /^-?\d+$/.test(str(netNode[1]).trim())) {
          const netId = Math.round(num(netNode[1], 0));
          if (!declaredNets.has(netId)) {
            diagnostics.push({
              ruleId: 'LINT_004_ORPHAN_NET_ID', severity: 'error', stageId: 'STAGE_01', line: findLineNumber(rawSource, `(net ${netNode[1]}`), astPath: `(footprint "${ref}" -> pad "${padNum}" -> net ${netId})`,
              title: `Orphan Undeclared Net ID (net ${netId}) in Pad ${ref}.${padNum}`,
              message: `Pad ${ref}.${padNum} references net ${netId}, which does not exist in the header (net ...) table.`,
              badSnippet: `(net ${netNode[1]} "${str(netNode[2])}")`,
              suggestedSExprFix: `Declare (net ${netId} "${str(netNode[2]) || 'NET'}") in root header table.`,
            });
          }
        }
        if (padType === 'smd' && layersNode) {
          const padLayers = layersNode.slice(1).map((x) => str(x));
          if (fpLayer === 'B.Cu' && padLayers.includes('F.Cu') && !padLayers.includes('B.Cu')) {
            diagnostics.push({
              ruleId: 'LINT_008_PAD_SIDE_MISMATCH', severity: 'error', stageId: 'STAGE_01', line: findLineNumber(rawSource, `"${ref}"`), astPath: `(footprint "${ref}" -> pad "${padNum}")`,
              title: `Python Layer-Flip Bug: ${ref} is on B.Cu but SMD Pad ${padNum} is on F.Cu`,
              message: `Footprint ${ref} header specifies (layer "B.Cu"), but SMD pad ${padNum} still specifies ("F.Cu" "F.Paste" "F.Mask").`,
              badSnippet: `(pad "${padNum}" smd rect ... (layers "F.Cu" "F.Paste" "F.Mask"))`,
              suggestedSExprFix: `(pad "${padNum}" smd rect ... (layers "B.Cu" "B.Paste" "B.Mask"))`,
            });
            break;
          }
        }
      }
    } else if (tag === 'segment') {
      const sNode = findChild(node, 'start');
      const eNode = findChild(node, 'end');
      const wNode = findChild(node, 'width');
      const nNode = findChild(node, 'net');
      if (sNode && eNode) {
        const sx = num(sNode[1]);
        const sy = num(sNode[2]);
        const ex = num(eNode[1]);
        const ey = num(eNode[2]);
        const len = Math.hypot(ex - sx, ey - sy);
        if (len < 0.005) {
          diagnostics.push({
            ruleId: 'LINT_006_ZERO_LEN_SEGMENT', severity: 'warning', stageId: 'STAGE_05', line: findLineNumber(rawSource, `(start ${sNode[1]}`), astPath: `(segment (start ${sx} ${sy}))`,
            title: `Zero-Length Degenerate Track Segment (${len.toFixed(4)}mm)`,
            message: `Track segment at (${sx}, ${sy}) has start == end and should be pruned.`,
            badSnippet: `(segment (start ${sx} ${sy}) (end ${ex} ${ey}) ...)`,
            suggestedSExprFix: `;; Delete degenerate zero-length (segment ...) node`, x: sx, y: sy,
          });
        }
      }
      if (wNode && num(wNode[1], 0.2) < 0.12) {
        const w = num(wNode[1]);
        diagnostics.push({
          ruleId: 'LINT_009_SUB_FAB_GEOMETRY', severity: 'error', stageId: 'STAGE_05', line: findLineNumber(rawSource, `(width ${wNode[1]})`), astPath: `(segment -> width ${w})`,
          title: `Sub-Manufacturable Track Width (${w}mm < 0.127mm Fab Limit)`,
          message: `Track width ${w}mm violates standard 5-mil (0.127mm) fabrication rules.`,
          badSnippet: `(width ${w})`,
          suggestedSExprFix: `(width 0.15)`,
        });
      }
      if (nNode && nNode[1] !== undefined && /^-?\d+$/.test(str(nNode[1]).trim())) {
        const netId = Math.round(num(nNode[1], 0));
        if (!declaredNets.has(netId)) {
          diagnostics.push({
            ruleId: 'LINT_004_ORPHAN_NET_ID', severity: 'error', stageId: 'STAGE_01', line: findLineNumber(rawSource, `(net ${netId})`), astPath: `(segment -> net ${netId})`,
            title: `Orphan Undeclared Net ID (net ${netId}) in Track Segment`,
            message: `Segment references (net ${netId}), which does not exist in the header (net ...) table.`,
            badSnippet: `(net ${netId})`,
            suggestedSExprFix: `(net ${netId} "AUTOGEN_NET_${netId}")`,
          });
        }
      }
    } else if (tag === 'via') {
      const atNode = findChild(node, 'at');
      const szNode = findChild(node, 'size');
      const drNode = findChild(node, 'drill');
      const nNode = findChild(node, 'net');
      const vx = atNode ? num(atNode[1], 0) : 0;
      const vy = atNode ? num(atNode[2], 0) : 0;
      const viaSize = szNode ? num(szNode[1], 0.6) : 0.6;
      const viaDrill = drNode ? num(drNode[1], 0.3) : 0.3;
      const annularRing = (viaSize - viaDrill) / 2;
      if (viaDrill <= 0.12 || viaSize <= viaDrill || annularRing < 0.12) {
        diagnostics.push({
          ruleId: 'LINT_009_VIA_ANNULAR_RING', severity: viaDrill <= 0.12 || viaSize <= viaDrill || annularRing < 0.075 ? 'error' : 'warning', stageId: 'STAGE_05', line: findLineNumber(rawSource, `(via`), astPath: `(via (at ${vx} ${vy}) -> size ${viaSize} drill ${viaDrill})`,
          title: `Sub-Manufacturable Via Annular Ring (${annularRing.toFixed(3)}mm < 0.125mm Fab Limit)`,
          message: `Via at (${vx}, ${vy}) has size=${viaSize}mm and drill=${viaDrill}mm (annular ring ${annularRing.toFixed(3)}mm).`,
          badSnippet: `(via (at ${vx} ${vy}) (size ${viaSize}) (drill ${viaDrill}) ...)`,
          suggestedSExprFix: `(via (at ${vx} ${vy}) (size ${Math.max(0.6, viaDrill + 0.3).toFixed(2)}) (drill ${Math.max(0.3, viaDrill).toFixed(2)}) ...)`, x: vx, y: vy,
        });
      }
      if (nNode && nNode[1] !== undefined && /^-?\d+$/.test(str(nNode[1]).trim())) {
        const netId = Math.round(num(nNode[1], 0));
        if (!declaredNets.has(netId)) {
          diagnostics.push({
            ruleId: 'LINT_004_ORPHAN_NET_ID', severity: 'error', stageId: 'STAGE_01', line: findLineNumber(rawSource, `(net ${netId})`), astPath: `(via -> net ${netId})`,
            title: `Orphan Undeclared Net ID (net ${netId}) in Via`,
            message: `Via references (net ${netId}), which does not exist in the header (net ...) table.`,
            badSnippet: `(net ${netId})`,
            suggestedSExprFix: `(net ${netId} "AUTOGEN_NET_${netId}")`, x: vx, y: vy,
          });
        }
      }
    }
  }

  // LINT_002_MISSING_EDGE_CUTS: Check that board has an Edge.Cuts outline
  if (!rawSource.includes('"Edge.Cuts"') && !rawSource.includes('Edge.Cuts')) {
    diagnostics.push({
      ruleId: 'LINT_002_MISSING_EDGE_CUTS', severity: 'error', stageId: 'STAGE_01', line: 1, astPath: '(kicad_pcb -> Edge.Cuts)',
      title: 'Missing Edge.Cuts Board Perimeter Outline',
      message: 'Valid KiCad PCB files must define a closed mechanical outline on the "Edge.Cuts" layer.',
      badSnippet: '(kicad_pcb ...)',
      suggestedSExprFix: '(gr_rect (start 0 0) (end 50 40) (layer "Edge.Cuts") (width 0.1))',
    });
  }

  // 3. Semantic & Geometric Linting on Hydrated Model
  const board = parseKiCadPcbSExpr(rawSource, fileName);

  // LINT_010: Near-miss unsnapped track endpoint detector (ignore teardrops & endpoints cleanly inside pad copper)
  const padCenters: Array<{ ref: string; pad: string; netId: number; x: number; y: number; w: number; h: number; kRot: number; shape: string; layer: string; isTht: boolean }> = [];
  for (const fp of board.footprints) {
    for (const p of fp.pads) {
      if (p.netId > 0) {
        const wc = getWorldPadCenter(fp, p.relX, p.relY);
        const kRot = p.rotation !== undefined ? p.rotation : -fp.rotation;
        const isTht = p.type === 'thru_hole' || p.layers.some((l) => (l as string) === '*.Cu');
        padCenters.push({ ref: fp.ref, pad: p.number, netId: p.netId, x: wc.x, y: wc.y, w: p.width, h: p.height, kRot, shape: p.shape, layer: fp.layer, isTht });
      }
    }
  }
  const flatSegsForTd = board.tracks.flatMap((t) =>
    t.points.length >= 2 ? [{ id: t.id, netId: t.netId, layer: t.layer, x1: t.points[0].x, y1: t.points[0].y, x2: t.points[t.points.length - 1].x, y2: t.points[t.points.length - 1].y }] : []
  );
  const tdFlanks = collectTeardropFlankKeys(board, flatSegsForTd);
  const vertexDegree = new Map<string, number>();
  for (const trk of board.tracks) {
    for (const pt of trk.points) {
      const k = `${trk.netId}_${trk.layer}_${pt.x.toFixed(2)}_${pt.y.toFixed(2)}`;
      vertexDegree.set(k, (vertexDegree.get(k) ?? 0) + 1);
    }
  }
  for (const trk of board.tracks) {
    if (trk.points.length >= 2) {
      const p0 = trk.points[0], p1 = trk.points[trk.points.length - 1];
      if (tdFlanks.has(segKey(trk.netId, trk.layer, p0.x, p0.y, p1.x, p1.y))) continue;
    }
    for (const pt of trk.points) {
      const k = `${trk.netId}_${trk.layer}_${pt.x.toFixed(2)}_${pt.y.toFixed(2)}`;
      if ((vertexDegree.get(k) ?? 1) >= 2) continue; // Continuous elbow/tee vertex
      for (const pc of padCenters) {
        if (pc.netId === trk.netId && (pc.isTht || pc.layer === trk.layer)) {
          if (pointToPadDist(pt.x, pt.y, pc.x, pc.y, pc.w, pc.h, pc.kRot, pc.shape) <= 0.01) continue;
          const d = Math.hypot(pt.x - pc.x, pt.y - pc.y);
          if (d > 0.025 && d < 0.28) {
            diagnostics.push({
              ruleId: 'LINT_010_UNSNAPPED_TRACK', severity: 'warning', stageId: 'STAGE_05', line: 1, astPath: `(segment "${trk.id}" -> ${pc.ref}.${pc.pad})`,
              title: `Near-Miss Unsnapped Track Endpoint (${d.toFixed(3)}mm from ${pc.ref}.${pc.pad})`,
              message: `Track on net [${trk.netName}] terminates ${d.toFixed(3)}mm off-center from pad ${pc.ref}.${pc.pad}.`,
              badSnippet: `(end ${pt.x} ${pt.y})`,
              suggestedSExprFix: `(end ${pc.x.toFixed(3)} ${pc.y.toFixed(3)})`, x: pc.x, y: pc.y,
            });
            break;
          }
        }
      }
    }
  }

  // LINT_012: 2D OBB SAT Courtyard Overlap with exact S-Expr (at newX newY rot) fix
  for (let i = 0; i < board.footprints.length; i++) {
    for (let j = i + 1; j < board.footprints.length; j++) {
      const a = board.footprints[i];
      const b = board.footprints[j];
      const sharesSpace = a.layer === b.layer || a.pads.some((p) => p.type === 'thru_hole') || b.pads.some((p) => p.type === 'thru_hole');
      if (!sharesSpace || a.subsystem === 'Mechanical' || b.subsystem === 'Mechanical') {
        continue;
      }
      const sat = computeObbIntersection(getFootprintObb(a), getFootprintObb(b));
      const sev = sat.overlaps ? classifyFootprintCollision(a, b, sat.overlapX, sat.overlapY, Math.hypot(sat.mtvX, sat.mtvY)) : 'ignore';
      if (sat.overlaps && sev !== 'ignore') {
        const fixX = Number((b.x + sat.mtvX * 1.15).toFixed(3));
        const fixY = Number((b.y + sat.mtvY * 1.15).toFixed(3));
        diagnostics.push({
          ruleId: 'LINT_012_COURTYARD_OBB_SAT', severity: sev, stageId: 'STAGE_03', line: findLineNumber(rawSource, `"${b.ref}"`), astPath: `(footprint "${b.ref}" ∩ "${a.ref}")`,
          title: `2D OBB Courtyard Collision: ${a.ref} ∩ ${b.ref}`,
          message: `Footprints ${a.ref} and ${b.ref} on ${a.layer} overlap. Apply MTV vector (${sat.mtvX.toFixed(2)}, ${sat.mtvY.toFixed(2)})mm.`,
          badSnippet: `(at ${b.x} ${b.y} ${-b.rotation})`,
          suggestedSExprFix: `(at ${fixX} ${fixY} ${-b.rotation})`, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2,
        });
      }
    }
  }

  // LINT_011: Silkscreen Reference Overlapping Exposed Copper Pad on Same Side (F.SilkS + B.SilkS)
  const exposedPads: Array<{ ref: string; padNum: string; x: number; y: number; w: number; h: number; side: 'F.Cu' | 'B.Cu' | 'BOTH' }> = [];
  for (const fp of board.footprints) {
    for (const pad of fp.pads) {
      const padWorldDeg = pad.rotation !== undefined ? -pad.rotation : fp.rotation;
      const rad = (padWorldDeg * Math.PI) / 180;
      const cos = Math.abs(Math.cos(rad));
      const sin = Math.abs(Math.sin(rad));
      const center = getWorldPadCenter(fp, pad.relX, pad.relY);
      const side = pad.type === 'thru_hole' ? 'BOTH' : fp.layer;
      exposedPads.push({
        ref: fp.ref,
        padNum: pad.number, x: center.x, y: center.y,
        w: pad.width * cos + pad.height * sin,
        h: pad.width * sin + pad.height * cos,
        side,
      });
    }
  }
  for (const txt of board.silkTexts) {
    if (txt.layer !== 'F.SilkS' && txt.layer !== 'B.SilkS') continue;
    const targetSide = txt.layer === 'F.SilkS' ? 'F.Cu' : 'B.Cu';
    const rawW = Math.max(0.5, txt.text.length * txt.width * 0.55);
    const rawH = Math.max(0.4, txt.height * 0.75);
    const isVertTxt = Math.abs((((txt.rotation || 0) % 180) + 180) % 180 - 90) < 45;
    const approxW = isVertTxt ? rawH : rawW;
    const approxH = isVertTxt ? rawW : rawH;
    for (const pad of exposedPads) {
      if (pad.side !== 'BOTH' && pad.side !== targetSide) continue;
      const overlapX = Math.min(txt.x + approxW / 2, pad.x + pad.w / 2) - Math.max(txt.x - approxW / 2, pad.x - pad.w / 2);
      const overlapY = Math.min(txt.y + approxH / 2, pad.y + pad.h / 2) - Math.max(txt.y - approxH / 2, pad.y - pad.h / 2);
      if (overlapX > 0.18 && overlapY > 0.18 && Math.hypot(txt.x - pad.x, txt.y - pad.y) < Math.max(pad.w, pad.h) * 0.55) {
        diagnostics.push({
          ruleId: 'LINT_011_SILK_OVER_PAD', severity: 'error', stageId: 'STAGE_06', line: findLineNumber(rawSource, `"${txt.text}"`), astPath: `(silk "${txt.text}" on ${txt.layer} ∩ ${pad.ref}.${pad.padNum})`,
          title: `Silkscreen "${txt.text}" Overlaps Exposed Pad ${pad.ref}.${pad.padNum} (${txt.layer})`,
          message: `Silkscreen text "${txt.text}" on ${txt.layer} overlaps solder mask opening of pad ${pad.ref}.${pad.padNum}.`,
          badSnippet: `(at ${txt.x.toFixed(2)} ${txt.y.toFixed(2)} ${txt.rotation})`,
          suggestedSExprFix: `(at ${txt.x.toFixed(2)} ${(txt.y - 1.35).toFixed(2)} ${txt.rotation})`, x: txt.x, y: txt.y,
        });
        break;
      }
    }
  }

  // LINT_006_COPPER_CLEARANCE: Exact Cross-Net Copper Clearance Audit
  lintCrossNetCopperClearance(board, diagnostics);
  lintSilkscreenProductionRules(board, diagnostics);

    // LINT_014: Corpus Bottom-Side Passive Segregation Check
  const botFps = board.footprints.filter((f) => f.layer === 'B.Cu' && f.subsystem !== 'Mechanical');
  if (botFps.length >= 4) {
    const botPassives = botFps.filter((f) => /^[RCLD]\d/i.test(f.ref)).length;
    const ratio = (botPassives / botFps.length) * 100;
    if (ratio < 65) {
      diagnostics.push({
        ruleId: 'LINT_014_BOT_SEGREGATION', severity: 'suggestion', stageId: 'STAGE_03', line: 1, astPath: `(kicad_pcb -> B.Cu segregation)`,
        title: `Bottom-Side Active Component Ratio High (${ratio.toFixed(1)}% passives vs 84.5% Corpus Prior)`,
        message: `35-Board Corpus Prior recommends placing primary ICs/headers on F.Cu and segregating >=75% of B.Cu parts to decoupling passives.`,
        badSnippet: `(layer "B.Cu") ;; on active IC/connector`,
        suggestedSExprFix: `(layer "F.Cu") ;; keep tall/active parts on Top side, decouplers on B.Cu`,
      });
    }
  }

  const errorCount = diagnostics.filter((d) => d.severity === 'error').length;
  const warningCount = diagnostics.filter((d) => d.severity === 'warning').length;
  const suggestionCount = diagnostics.filter((d) => d.severity === 'suggestion').length;
  const scoreOutOf100 = Math.max(0, 100 - errorCount * 15 - warningCount * 4 - suggestionCount * 1);

  return {
    fileName,
    validSyntax: depth === 0,
    errorCount,
    warningCount,
    suggestionCount,
    scoreOutOf100,
    diagnostics: diagnostics.slice(0, 50),
  };
}

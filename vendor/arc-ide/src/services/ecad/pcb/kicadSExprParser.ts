import {
  findAllChildren,
  findChild,
  isList,
  isNodeHidden,
  num,
  SExpr,
  str,
  tokenizeAndParseSExpr,
} from './sexprTokenizer';
import {
  KiCadBoardData,
  KiCadFootprint,
  KiCadLayerId,
  KiCadPad,
  KiCadSilkText,
  KiCadTrack,
  KiCadVia,
  KiCadZone,
} from './types';
import { computeRealBoardConnectivity } from './pcbConnectivityAndClearance';
export { type SExpr, tokenizeAndParseSExpr };
function normalizeCopperLayer(raw: string): 'F.Cu' | 'In1.Cu' | 'In2.Cu' | 'B.Cu' {
  if (raw === 'B.Cu' || raw.startsWith('B.')) return 'B.Cu';
  if (raw === 'In1.Cu' || raw === 'In3.Cu') return 'In1.Cu';
  if (raw === 'In2.Cu' || raw === 'In4.Cu') return 'In2.Cu';
  return 'F.Cu';
}
export function parseKiCadPcbSExpr(rawSource: string, fileName = 'imported_board.kicad_pcb'): KiCadBoardData {
  const parsedRoots = tokenizeAndParseSExpr(rawSource);
  const pcbRoot = parsedRoots.find((n): n is SExpr[] => isList(n, 'kicad_pcb')) || [];
  const nets = new Map<number, string>();
  const netNameToId = new Map<string, number>();
  let nextSyntheticNetId = 1;
  const resolveNetNode = (nNode: SExpr[] | undefined): { netId: number; netName: string } => {
    if (!nNode || nNode.length < 2) return { netId: 0, netName: '' };
    const first = str(nNode[1], '');
    if (/^-?\d+$/.test(first.trim())) {
      const id = Math.max(0, Math.round(Number(first)));
      const name = str(nNode[2], nets.get(id) || '');
      if (id > 0 && name && !netNameToId.has(name)) netNameToId.set(name, id);
      if (id >= nextSyntheticNetId) nextSyntheticNetId = id + 1;
      return { netId: id, netName: name };
    }
    if (!first) return { netId: 0, netName: '' };
    const existing = netNameToId.get(first);
    if (existing !== undefined) return { netId: existing, netName: first };
    const id = nextSyntheticNetId++;
    nets.set(id, first); netNameToId.set(first, id);
    return { netId: id, netName: first };
  };
  const edgePoints: Array<{ x: number; y: number }> = [];
  const footprints: KiCadFootprint[] = [];
  const tracks: KiCadTrack[] = [];
  const vias: KiCadVia[] = [];
  const zones: KiCadZone[] = [];
  const silkTexts: KiCadSilkText[] = [];
  let parsedCopperLayers = 0;
  let parsedThicknessMm = 1.6;
  for (let i = 1; i < pcbRoot.length; i++) {
    const node = pcbRoot[i];
    if (!Array.isArray(node) || node.length === 0) continue;
    const tag = str(node[0]);
    if (tag === 'layers') {
      for (let j = 1; j < node.length; j++) {
        const lDef = node[j];
        if (Array.isArray(lDef) && lDef.length >= 3) {
          const lName = str(lDef[1]);
          const lType = str(lDef[2]);
          if (lName.endsWith('.Cu') || lType === 'signal' || lType === 'power' || lType === 'mixed') {
            parsedCopperLayers++;
          }
        }
      }
    } else if (tag === 'general') {
      const thNode = findChild(node, 'thickness');
      if (thNode) parsedThicknessMm = num(thNode[1], 1.6);
    } else if (tag === 'net') {
      const { netId, netName } = resolveNetNode(node);
      nets.set(netId, netName);
    } else if (tag === 'gr_line' || tag === 'gr_arc' || tag === 'gr_rect') {
      const layerNode = findChild(node, 'layer');
      const layerName = layerNode ? str(layerNode[1]) : '';
      if (layerName === 'Edge.Cuts') {
        const sNode = findChild(node, 'start');
        const eNode = findChild(node, 'end');
        if (sNode && eNode) {
          edgePoints.push(
            { x: num(sNode[1]), y: num(sNode[2]) },
            { x: num(eNode[1]), y: num(eNode[2]) }
          );
        }
      }
    } else if (tag === 'footprint' || tag === 'module') {
      const parsedFp = parseFootprintNode(node, nets, silkTexts.length, resolveNetNode);
      footprints.push(parsedFp.footprint);
      if (parsedFp.silkText) {
        silkTexts.push(parsedFp.silkText);
      }
    } else if (tag === 'segment' || tag === 'arc') {
      const sNode = findChild(node, 'start');
      const eNode = findChild(node, 'end');
      const wNode = findChild(node, 'width');
      const lNode = findChild(node, 'layer');
      const nNode = findChild(node, 'net');
      if (sNode && eNode) {
        const resolved = resolveNetNode(nNode);
        const netId = resolved.netId;
        const netName = resolved.netName || nets.get(netId) || `NET_${netId}`;
        tracks.push({
          id: `trk_${tracks.length}`,
          netId,
          netName,
          layer: normalizeCopperLayer(lNode ? str(lNode[1], 'F.Cu') : 'F.Cu'),
          width: wNode ? num(wNode[1], 0.25) : 0.25,
          isDiffPair: netName.includes('DP') || netName.includes('DM') || netName.includes('D+') || netName.includes('D-'),
          points: [
            { x: num(sNode[1]), y: num(sNode[2]) },
            { x: num(eNode[1]), y: num(eNode[2]) },
          ],
        });
      }
    } else if (tag === 'via') {
      const atNode = findChild(node, 'at');
      const szNode = findChild(node, 'size');
      const drNode = findChild(node, 'drill');
      const nNode = findChild(node, 'net');
      if (atNode) {
        const resolved = resolveNetNode(nNode);
        const netId = resolved.netId;
        const netName = resolved.netName || nets.get(netId) || `NET_${netId}`;
        vias.push({
          id: `via_${vias.length}`,
          x: num(atNode[1]),
          y: num(atNode[2]),
          size: szNode ? num(szNode[1], 0.6) : 0.6,
          drill: drNode ? num(drNode[1], 0.3) : 0.3,
          netId,
          netName,
          type: netName === 'GND' ? 'gnd_stitch' : 'signal',
        });
      }
    } else if (tag === 'zone') {
      for (const z of parseZoneNodes(node, zones.length, nets)) zones.push(z);
    }
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const pt of edgePoints) {
    minX = Math.min(minX, pt.x);
    minY = Math.min(minY, pt.y);
    maxX = Math.max(maxX, pt.x);
    maxY = Math.max(maxY, pt.y);
  }
  if (!Number.isFinite(minX)) {
    for (const fp of footprints) {
      minX = Math.min(minX, fp.x - fp.courtyardWidth / 2 - 2);
      minY = Math.min(minY, fp.y - fp.courtyardLength / 2 - 2);
      maxX = Math.max(maxX, fp.x + fp.courtyardWidth / 2 + 2);
      maxY = Math.max(maxY, fp.y + fp.courtyardLength / 2 + 2);
    }
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 60;
    maxY = 45;
  }
  const dx = -minX;
  const dy = -minY;
  if (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01) {
    for (const fp of footprints) {
      fp.x = Number((fp.x + dx).toFixed(3));
      fp.y = Number((fp.y + dy).toFixed(3));
    }
    for (const tr of tracks) {
      for (const pt of tr.points) {
        pt.x = Number((pt.x + dx).toFixed(3));
        pt.y = Number((pt.y + dy).toFixed(3));
      }
    }
    for (const v of vias) {
      v.x = Number((v.x + dx).toFixed(3));
      v.y = Number((v.y + dy).toFixed(3));
    }
    for (const z of zones) {
      for (const pt of z.polygon) {
        pt.x = Number((pt.x + dx).toFixed(3));
        pt.y = Number((pt.y + dy).toFixed(3));
      }
    }
    for (const s of silkTexts) {
      s.x = Number((s.x + dx).toFixed(3));
      s.y = Number((s.y + dy).toFixed(3));
    }
  }
  const normalizedLayers: 2 | 4 | 6 =
    parsedCopperLayers >= 6 ? 6 : parsedCopperLayers >= 4 ? 4 : 2;
  const zoneMeta = zones.map((z) => {
    let zMinX = Infinity, zMaxX = -Infinity, zMinY = Infinity, zMaxY = -Infinity;
    for (const pt of z.polygon) {
      if (pt.x < zMinX) zMinX = pt.x; if (pt.x > zMaxX) zMaxX = pt.x;
      if (pt.y < zMinY) zMinY = pt.y; if (pt.y > zMaxY) zMaxY = pt.y;
    }
    return { ...z, minX: zMinX, maxX: zMaxX, minY: zMinY, maxY: zMaxY };
  });
  const boardObj: KiCadBoardData = {
    projectName: fileName.replace(/\.kicad_pcb$/i, ''),
    revision: 'IMPORTED KI-AST',
    widthMm: Math.max(16, Number((maxX - minX).toFixed(2))),
    heightMm: Math.max(16, Number((maxY - minY).toFixed(2))),
    cornerRadiusMm: 1.5,
    layerCount: normalizedLayers,
    thicknessMm: parsedThicknessMm,
    footprints,
    tracks,
    vias,
    zones,
    silkTexts,
    unroutedNets: [],
  };
  boardObj.unroutedNets = computeRealBoardConnectivity(boardObj, zoneMeta);
  return boardObj;
}
function parseFootprintNode(
  node: SExpr[],
  nets: Map<number, string>,
  silkIdx: number,
  resolveNetNode: (nNode: SExpr[] | undefined) => { netId: number; netName: string }
): { footprint: KiCadFootprint; silkText: KiCadSilkText | null } {
  const fpid = str(node[1], 'Package:Custom');
  const layerNode = findChild(node, 'layer');
  const atNode = findChild(node, 'at');
  let fx = atNode ? num(atNode[1]) : 0;
  let fy = atNode ? num(atNode[2]) : 0;
  // Convert KiCad S-expression CCW angle into unified Y-down CW angle
  const frot = atNode ? -num(atNode[3], 0) : 0;
  const side: 'F.Cu' | 'B.Cu' = layerNode && str(layerNode[1]).startsWith('B') ? 'B.Cu' : 'F.Cu';
  let ref = 'U?';
  let value = 'PART';
  let silkRelX = 0;
  let silkRelY = -1.6;
  let silkRot = 0;
  let silkH = 1.0;
  let silkW = 1.0;
  let silkT = 0.15;
  let refHidden = false;
  let silkMirrored = false;
  let refLayer = side === 'B.Cu' ? 'B.SilkS' : 'F.SilkS';
  for (const prop of findAllChildren(node, 'property')) {
    const k = str(prop[1]);
    const v = str(prop[2]);
    if (k === 'Reference') {
      ref = v;
      refHidden = isNodeHidden(prop);
      const lNode = findChild(prop, 'layer');
      if (lNode) refLayer = str(lNode[1], refLayer);
      const pAt = findChild(prop, 'at');
      if (pAt) {
        silkRelX = num(pAt[1]);
        silkRelY = num(pAt[2]);
        if (pAt[3] !== undefined) silkRot = num(pAt[3], 0);
      }
      const eff = findChild(prop, 'effects');
      const jst = eff ? findChild(eff, 'justify') : undefined;
      if (jst && jst.slice(1).some((tok) => str(tok) === 'mirror')) {
        silkMirrored = true;
      }
      const font = eff ? findChild(eff, 'font') : undefined;
      if (font) {
        const sz = findChild(font, 'size');
        const th = findChild(font, 'thickness');
        if (sz) {
          silkH = num(sz[1], 1.0);
          silkW = num(sz[2], 1.0);
        }
        if (th) silkT = num(th[1], 0.15);
      }
    } else if (k === 'Value') {
      value = v;
    }
  }
  for (const txt of findAllChildren(node, 'fp_text')) {
    const kind = str(txt[1]);
    const val = str(txt[2]);
    if (kind === 'reference') {
      ref = val;
      refHidden = isNodeHidden(txt);
      const lNode = findChild(txt, 'layer');
      if (lNode) refLayer = str(lNode[1], refLayer);
      const tAt = findChild(txt, 'at');
      if (tAt) {
        silkRelX = num(tAt[1]);
        silkRelY = num(tAt[2]);
        if (tAt[3] !== undefined) silkRot = num(tAt[3], 0);
      }
      const eff = findChild(txt, 'effects');
      const jst = eff ? findChild(eff, 'justify') : undefined;
      if (jst && jst.slice(1).some((tok) => str(tok) === 'mirror')) {
        silkMirrored = true;
      }
      const font = eff ? findChild(eff, 'font') : undefined;
      if (font) {
        const sz = findChild(font, 'size');
        const th = findChild(font, 'thickness');
        if (sz) {
          silkH = num(sz[1], 1.0);
          silkW = num(sz[2], 1.0);
        }
        if (th) silkT = num(th[1], 0.15);
      }
    } else if (kind === 'value') {
      value = val;
    }
  }
  const pads: KiCadPad[] = [];
  for (const pNode of findAllChildren(node, 'pad')) {
    const number = str(pNode[1], '1');
    const typeRaw = str(pNode[2], 'smd');
    const shapeRaw = str(pNode[3], 'rect');
    const pAt = findChild(pNode, 'at');
    const pSz = findChild(pNode, 'size');
    const pDr = findChild(pNode, 'drill');
    const pNet = findChild(pNode, 'net');
    const { netId, netName } = resolveNetNode(pNet);
    const pLayersNode = findChild(pNode, 'layers');
    const rawPadLayers = pLayersNode
      ? pLayersNode.slice(1).map((x) => str(x)).filter(Boolean)
      : [];
    const parsedLayers = (rawPadLayers.length > 0
      ? rawPadLayers.flatMap((l) => (l === '*.Cu' ? ['F.Cu', 'In1.Cu', 'In2.Cu', 'B.Cu'] : l === '*.Mask' ? ['F.Mask', 'B.Mask'] : [l]))
      : typeRaw === 'thru_hole' ? ['F.Cu', 'In1.Cu', 'In2.Cu', 'B.Cu', 'F.Mask', 'B.Mask'] : [side, side === 'F.Cu' ? 'F.Mask' : 'B.Mask']) as KiCadLayerId[];
    pads.push({
      number,
      type: typeRaw === 'thru_hole' || typeRaw === 'np_thru_hole' ? typeRaw : 'smd',
      shape:
        shapeRaw === 'circle' || shapeRaw === 'oval' || shapeRaw === 'roundrect'
          ? shapeRaw
          : 'rect',
      relX: pAt ? num(pAt[1]) : 0,
      relY: pAt ? num(pAt[2]) : 0,
      rotation: pAt && pAt[3] !== undefined ? num(pAt[3], 0) : undefined,
      width: pSz ? num(pSz[1], 0.6) : 0.6,
      height: pSz ? num(pSz[2], 0.6) : 0.6,
      drill: pDr ? num(pDr[1]) : undefined,
      layers: parsedLayers,
      netId,
      netName,
    });
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pads) {
    const localDeg = p.rotation !== undefined ? p.rotation + frot : 0;
    const pRad = (localDeg * Math.PI) / 180;
    const pCos = Math.abs(Math.cos(pRad));
    const pSin = Math.abs(Math.sin(pRad));
    const pw = p.width * pCos + p.height * pSin;
    const ph = p.width * pSin + p.height * pCos;
    minX = Math.min(minX, p.relX - pw / 2);
    minY = Math.min(minY, p.relY - ph / 2);
    maxX = Math.max(maxX, p.relX + pw / 2);
    maxY = Math.max(maxY, p.relY + ph / 2);
  }
  if (!Number.isFinite(minX)) {
    minX = -0.6;
    minY = -0.6;
    maxX = 0.6;
    maxY = 0.6;
  }

  // Re-center Pin-1-anchored through-hole/connector footprints using unified CW rotation
  const localMidX = (minX + maxX) / 2;
  const localMidY = (minY + maxY) / 2;
  const rad = (frot * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  if (Math.abs(localMidX) > 0.05 || Math.abs(localMidY) > 0.05) {
    fx += localMidX * cos - localMidY * sin;
    fy += localMidX * sin + localMidY * cos;
    for (const p of pads) {
      p.relX = Number((p.relX - localMidX).toFixed(3));
      p.relY = Number((p.relY - localMidY).toFixed(3));
    }
    silkRelX -= localMidX;
    silkRelY -= localMidY;
  }

  const bodyW = Math.max(0.4, Number((maxX - minX).toFixed(2)));
  const bodyL = Math.max(0.4, Number((maxY - minY).toFixed(2)));
  const isHollowMezzanineCarrier =
    Math.min(bodyW, bodyL) >= 14.0 && Math.max(bodyW, bodyL) >= 22.0;
  const metaLower = `${fpid} ${value} ${ref}`.toLowerCase();
  const isMechanicalOrShield = isHollowMezzanineCarrier || (pads.length === 0) ||
    /^(h|mh|g|tp|fid|fd|module|logo|nt)/i.test(ref) ||
    /(shield|supp|mounting|proto-area|breakout|testpoint|logo|hole|cases-fp|compute-module|kibuzzard)/i.test(metaLower);

  const pkgType = inferPackageType(ref, fpid, pads.length);
  const footprint: KiCadFootprint = {
    ref,
    value,
    footprintLibrary: fpid,
    packageType: pkgType,
    layer: side,
    x: Number(fx.toFixed(3)),
    y: Number(fy.toFixed(3)),
    rotation: frot,
    bodyWidth: bodyW,
    bodyLength: bodyL,
    bodyHeight: pkgType === 'USB-C' || pkgType === 'Header-1x6' ? 3.5 : 1.2,
    courtyardWidth: Number(bodyW.toFixed(2)),
    courtyardLength: Number(bodyL.toFixed(2)),
    polarized: !isMechanicalOrShield && (ref.startsWith('U') || ref.startsWith('D')),
    hasPolarityMark: true,
    pads,
    subsystem: isMechanicalOrShield
      ? 'Mechanical'
      : ref.startsWith('J')
        ? 'IO_Header'
        : ref.startsWith('U')
          ? 'MCU_Core'
          : ref.startsWith('D')
            ? 'USB_ESD'
            : 'Power_Buck',
  };

  let silkText: KiCadSilkText | null = null;
  // Omit hidden or legacy Eagle/KiCad micro-text (< 0.55mm left at 0,0 inside 0402 pad gaps)
  const isCenteredMicroText = silkH < 0.55 && Math.hypot(silkRelX, silkRelY) < 0.25;
  if (!refHidden && !isCenteredMicroText && !isMechanicalOrShield && refLayer.includes('Silk')) {
    const worldSilkX = fx + (silkRelX * cos - silkRelY * sin);
    const worldSilkY = fy + (silkRelX * sin + silkRelY * cos);
    const normSilkRot = ((silkRot % 360) + 360) % 360;
    silkText = {
      id: `fp_silk_${silkIdx}_${ref}`,
      text: ref,
      category: 'reference',
      layer: refLayer === 'B.SilkS' || refLayer === 'B.Silkscreen' ? 'B.SilkS' : 'F.SilkS',
      x: Number(worldSilkX.toFixed(3)),
      y: Number(worldSilkY.toFixed(3)),
      rotation: Number(normSilkRot.toFixed(1)),
      height: Number(silkH.toFixed(3)),
      width: Number(silkW.toFixed(3)),
      thickness: Number(silkT.toFixed(3)),
      mirrored: silkMirrored,
      parentRef: ref,
    };
  }

  return { footprint, silkText };
}

function inferPackageType(
  ref: string,
  fpid: string,
  padCount: number
): KiCadFootprint['packageType'] {
  if (ref.startsWith('H') || fpid.includes('MountingHole')) return 'M3-Hole';
  if (fpid.includes('USB')) return 'USB-C';
  if (ref.startsWith('J') || fpid.includes('Header') || fpid.includes('Conn')) return 'Header-1x6';
  if (padCount >= 32) return 'LQFP-64';
  if (padCount >= 12) return 'QFN-14';
  if (padCount >= 8) return 'TSOT-23-8';
  if (padCount >= 5) return 'SOT-23-6';
  if (ref.startsWith('Y')) return 'Crystal-3225';
  if (ref.startsWith('L')) return 'Inductor-4040';
  if (ref.startsWith('D') || ref.startsWith('LED')) return 'LED-0603';
  return '0603';
}

function parseZoneNodes(node: SExpr[], idx: number, nets: Map<number, string>): KiCadZone[] {
  const nNode = findChild(node, 'net');
  const nnNode = findChild(node, 'net_name');
  const netId = nNode ? Math.round(num(nNode[1])) : 1;
  const netName = nnNode ? str(nnNode[1], nets.get(netId) || 'GND') : (nets.get(netId) || 'GND');
  const out: KiCadZone[] = [];
  const filledPolys = findAllChildren(node, 'filled_polygon');
  for (let fi = 0; fi < filledPolys.length; fi++) {
    const fp = filledPolys[fi];
    const flNode = findChild(fp, 'layer');
    const ptsNode = findChild(fp, 'pts');
    if (!ptsNode) continue;
    const polygon: Array<{ x: number; y: number }> = [];
    for (const xy of findAllChildren(ptsNode, 'xy')) polygon.push({ x: num(xy[1]), y: num(xy[2]) });
    if (polygon.length >= 3) {
      out.push({ id: `zone_${idx}_${fi}`, filled: true, name: `${netName} Copper Pour`, netName, layer: normalizeCopperLayer(flNode ? str(flNode[1], 'In1.Cu') : 'In1.Cu'), polygon, clearance: 0.25, thermalRelief: true });
    }
  }
  if (out.length > 0) return out;
  const singleLayer = findChild(node, 'layer');
  const multiLayers = findChild(node, 'layers');
  const layerNames = singleLayer ? [str(singleLayer[1], 'In1.Cu')] : multiLayers ? multiLayers.slice(1).map((x) => str(x)).filter((x) => x.endsWith('.Cu')) : ['In1.Cu'];
  const polyNode = findChild(node, 'polygon');
  const ptsNode = polyNode ? findChild(polyNode, 'pts') : undefined;
  if (!ptsNode) return out;
  const polygon: Array<{ x: number; y: number }> = [];
  for (const xy of findAllChildren(ptsNode, 'xy')) polygon.push({ x: num(xy[1]), y: num(xy[2]) });
  if (polygon.length < 3) return out;
  for (let li = 0; li < layerNames.length; li++) {
    out.push({ id: `zone_${idx}_L${li}`, filled: false, name: `${netName} Copper Pour`, netName, layer: normalizeCopperLayer(layerNames[li]), polygon, clearance: 0.25, thermalRelief: true });
  }
  return out;
}

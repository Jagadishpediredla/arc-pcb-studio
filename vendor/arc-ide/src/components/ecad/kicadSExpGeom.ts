import type { EcadComponentSummary } from '../../stores/ecad/ecadTypes';
import type {
    ResolvedSchSymbolMeta,
    SchGraphicRect,
    SchGraphicText,
    SchLabelAnchor,
    SchSymbolPropertyField,
    SchematicSymbolPrimitives,
    SchematicWireSegment,
    SchPinPoint,
    SymbolVectorCircle,
    SymbolVectorLine,
    SymbolVectorPath,
    SymbolVectorRect,
} from './ecadSchTypes';

import {
    buildSvgArcPath,
    findChild,
    getFillType,
    head,
    isPwrFlagSymbol,
    numVal,
    parseSExp,
    transformPoint,
    type SExpNode,
} from './kicadSExpUtils';

export { transformPoint, type SExpNode, type SchLabelAnchor };

export interface KicadSheetAstExtract {
    rawWires: SchematicWireSegment[];
    junctions: Array<{ x: number; y: number }>;
    labels: SchLabelAnchor[];
    noConnects: Array<{ x: number; y: number }>;
    symbolPrimitives: Map<string, SchematicSymbolPrimitives[]>;
    placedSymbols: Map<string, ResolvedSchSymbolMeta[]>;
    powerPrimitives: SchematicSymbolPrimitives[];
    compSummaries: Map<string, EcadComponentSummary>;
    compPins: SchPinPoint[];
    powerPins: Array<{ name: string; x: number; y: number; ref?: string }>;
    graphicRects: SchGraphicRect[];
    graphicTexts: SchGraphicText[];
}

interface LibSubUnit {
    unit: number;
    convert: number;
    items: SExpNode[];
}

interface LibSymDef {
    id: string;
    isPower: boolean;
    extendsId: string | null;
    subUnits: LibSubUnit[];
}

function collectLibSymbols(ast: SExpNode[]): Map<string, LibSymDef> {
    const map = new Map<string, LibSymDef>();
    const libBlock = findChild(ast, 'lib_symbols');
    if (!libBlock) return map;

    for (let i = 1; i < libBlock.length; i++) {
        const sym = libBlock[i];
        if (!Array.isArray(sym) || sym[0] !== 'symbol' || typeof sym[1] !== 'string') continue;
        const id = sym[1];
        const isPower = Boolean(findChild(sym, 'power'));
        const ext = findChild(sym, 'extends');
        const extendsId = ext && typeof ext[1] === 'string' ? ext[1] : null;
        const subUnits: LibSubUnit[] = [];

        for (let j = 2; j < sym.length; j++) {
            const sub = sym[j];
            if (!Array.isArray(sub) || sub[0] !== 'symbol' || typeof sub[1] !== 'string') continue;
            const m = /_(\d+)_(\d+)$/.exec(sub[1]);
            const unit = m ? parseInt(m[1], 10) : 0;
            const convert = m ? parseInt(m[2], 10) : 0;
            const items: SExpNode[] = [];
            for (let k = 2; k < sub.length; k++) items.push(sub[k]);
            subUnits.push({ unit, convert, items });
        }
        map.set(id, { id, isPower, extendsId, subUnits });
    }
    return map;
}

function resolveLibSubUnits(libMap: Map<string, LibSymDef>, id: string): { isPower: boolean; subUnits: LibSubUnit[] } {
    const visited = new Set<string>();
    let cur = libMap.get(id);
    if (!cur) return { isPower: false, subUnits: [] };
    let isPower = cur.isPower;
    const units: LibSubUnit[] = [...cur.subUnits];

    while (cur?.extendsId && !visited.has(cur.id)) {
        visited.add(cur.id);
        const prefix = cur.id.includes(':') ? cur.id.split(':')[0] + ':' : '';
        const parent = libMap.get(cur.extendsId) || libMap.get(prefix + cur.extendsId);
        if (!parent) break;
        isPower = isPower || parent.isPower;
        if (units.length === 0) units.push(...parent.subUnits);
        cur = parent;
    }
    return { isPower, subUnits: units };
}

export function extractKicadSheetAst(schText: string): KicadSheetAstExtract {
    const ast = parseSExp(schText);
    const libMap = collectLibSymbols(ast);

    const rawWires: SchematicWireSegment[] = [];
    const junctions: Array<{ x: number; y: number }> = [];
    const labels: SchLabelAnchor[] = [];
    const noConnects: Array<{ x: number; y: number }> = [];
    const symbolPrimitives = new Map<string, SchematicSymbolPrimitives[]>();
    const placedSymbols = new Map<string, ResolvedSchSymbolMeta[]>();
    const powerPrimitives: SchematicSymbolPrimitives[] = [];
    const compSummaries = new Map<string, EcadComponentSummary>();
    const compPins: SchPinPoint[] = [];
    const powerPins: Array<{ name: string; x: number; y: number; ref?: string }> = [];
    const graphicRects: SchGraphicRect[] = [];
    const graphicTexts: SchGraphicText[] = [];

    for (let i = 1; i < ast.length; i++) {
        const node = ast[i];
        if (!Array.isArray(node)) continue;
        const h = head(node);

        if (h === 'wire') {
            const pts = findChild(node, 'pts');
            if (!pts) continue;
            const xyList: Array<{ x: number; y: number }> = [];
            for (let j = 1; j < pts.length; j++) {
                const pt = pts[j];
                if (Array.isArray(pt) && pt[0] === 'xy') {
                    xyList.push({ x: numVal(pt[1]), y: numVal(pt[2]) });
                }
            }
            for (let k = 0; k + 1 < xyList.length; k++) {
                rawWires.push({
                    x1: xyList[k].x,
                    y1: xyList[k].y,
                    x2: xyList[k + 1].x,
                    y2: xyList[k + 1].y,
                });
            }
        } else if (h === 'junction') {
            const at = findChild(node, 'at');
            if (at) junctions.push({ x: numVal(at[1]), y: numVal(at[2]) });
        } else if (h === 'no_connect') {
            const at = findChild(node, 'at');
            if (at) noConnects.push({ x: numVal(at[1]), y: numVal(at[2]) });
        } else if (h === 'label' || h === 'global_label' || h === 'hierarchical_label') {
            const text = typeof node[1] === 'string' ? node[1] : '';
            const at = findChild(node, 'at');
            const shapeNode = findChild(node, 'shape');
            const effNode = findChild(node, 'effects');
            let justify: 'left' | 'right' | 'center' | undefined;
            let fontSize: number | undefined;
            if (effNode) {
                const jNode = findChild(effNode, 'justify');
                if (jNode) {
                    for (let k = 1; k < jNode.length; k++) {
                        if (jNode[k] === 'left' || jNode[k] === 'right' || jNode[k] === 'center') {
                            justify = jNode[k] as 'left' | 'right' | 'center';
                            break;
                        }
                    }
                }
                const fNode = findChild(effNode, 'font');
                const szNode = fNode ? findChild(fNode, 'size') : null;
                if (szNode) {
                    const fs = numVal(szNode[1], 0);
                    if (fs > 0) fontSize = fs;
                }
            }
            if (text && at) {
                labels.push({
                    kind: h,
                    name: text,
                    x: numVal(at[1]),
                    y: numVal(at[2]),
                    angle: numVal(at[3], 0),
                    shape: shapeNode && typeof shapeNode[1] === 'string' ? shapeNode[1] : undefined,
                    justify,
                    fontSize,
                });
            }
        } else if (h === 'rectangle') {
            const st = findChild(node, 'start');
            const ed = findChild(node, 'end');
            if (st && ed) {
                graphicRects.push({
                    x1: numVal(st[1]),
                    y1: numVal(st[2]),
                    x2: numVal(ed[1]),
                    y2: numVal(ed[2]),
                });
            }
        } else if (h === 'text') {
            const txt = typeof node[1] === 'string' ? node[1] : '';
            const at = findChild(node, 'at');
            if (txt && at) {
                graphicTexts.push({
                    text: txt,
                    x: numVal(at[1]),
                    y: numVal(at[2]),
                    angle: numVal(at[3], 0),
                    size: 1.5,
                });
            }
        } else if (h === 'sheet') {
            for (let j = 1; j < node.length; j++) {
                const child = node[j];
                if (Array.isArray(child) && child[0] === 'pin' && typeof child[1] === 'string') {
                    const pat = findChild(child, 'at');
                    if (pat) {
                        labels.push({
                            kind: 'sheet_pin',
                            name: child[1],
                            x: numVal(pat[1]),
                            y: numVal(pat[2]),
                            angle: numVal(pat[3], 0),
                        });
                    }
                }
            }
        } else if (h === 'symbol') {
            const libNode = findChild(node, 'lib_id');
            const atNode = findChild(node, 'at');
            if (!libNode || typeof libNode[1] !== 'string' || !atNode) continue;

            const libId = libNode[1];
            const sx = numVal(atNode[1]);
            const sy = numVal(atNode[2]);
            const ang = numVal(atNode[3]);
            const unitNode = findChild(node, 'unit');
            const unit = unitNode ? Math.round(numVal(unitNode[1], 1)) : 1;
            const convNode = findChild(node, 'convert');
            const convert = convNode ? Math.round(numVal(convNode[1], 1)) : 1;
            const mirNode = findChild(node, 'mirror');
            const mirror = mirNode && typeof mirNode[1] === 'string' ? mirNode[1] : null;

            let ref = '';
            let val = '';
            let footprint = '';
            const properties: SchSymbolPropertyField[] = [];
            for (let j = 1; j < node.length; j++) {
                const c = node[j];
                if (Array.isArray(c) && c[0] === 'property' && typeof c[1] === 'string' && typeof c[2] === 'string') {
                    const key = c[1];
                    const text = c[2];
                    if (key === 'Reference') ref = text;
                    else if (key === 'Value') val = text;
                    else if (key === 'Footprint') footprint = text;
                    const pat = findChild(c, 'at');
                    const eff = findChild(c, 'effects');
                    const hidden = Boolean(eff && (eff.includes('hide') || findChild(eff, 'hide')));
                    if (pat) {
                        properties.push({
                            key,
                            text,
                            x: numVal(pat[1], sx),
                            y: numVal(pat[2], sy),
                            angle: numVal(pat[3], 0),
                            hidden,
                        });
                    }
                }
            }

            const { isPower, subUnits } = resolveLibSubUnits(libMap, libId);
            const isPwrFlag = isPwrFlagSymbol(ref, libId, val);
            const isPowerOrFlag = isPower || isPwrFlag || ref.startsWith('#PWR') || libId.startsWith('power:');

            const rects: SymbolVectorRect[] = [];
            const lines: SymbolVectorLine[] = [];
            const circles: SymbolVectorCircle[] = [];
            const paths: SymbolVectorPath[] = [];
            const pins: SchPinPoint[] = [];

            let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
            const pushBound = (x: number, y: number) => {
                if (x < minX) minX = x;
                if (y < minY) minY = y;
                if (x > maxX) maxX = x;
                if (y > maxY) maxY = y;
            };

            for (const sub of subUnits) {
                if (sub.unit !== 0 && sub.unit !== unit) continue;
                if (sub.convert !== 0 && sub.convert !== convert) continue;
                for (const item of sub.items) {
                    if (!Array.isArray(item)) continue;
                    const ih = head(item);

                    if (ih === 'rectangle') {
                        const s = findChild(item, 'start');
                        const e = findChild(item, 'end');
                        if (!s || !e) continue;
                        const filled = getFillType(item) === 'outline';
                        const p1 = transformPoint(numVal(s[1]), numVal(s[2]), sx, sy, ang, mirror);
                        const p2 = transformPoint(numVal(e[1]), numVal(e[2]), sx, sy, ang, mirror);
                        const rx = Math.min(p1.x, p2.x);
                        const ry = Math.min(p1.y, p2.y);
                        const rw = Math.abs(p2.x - p1.x);
                        const rh = Math.abs(p2.y - p1.y);
                        rects.push({ x: rx, y: ry, w: rw, h: rh, transform: null, filled });
                        pushBound(rx, ry);
                        pushBound(rx + rw, ry + rh);
                    } else if (ih === 'polyline') {
                        const pts = findChild(item, 'pts');
                        if (!pts) continue;
                        const wPts: Array<{ x: number; y: number }> = [];
                        for (let k = 1; k < pts.length; k++) {
                            const pt = pts[k];
                            if (Array.isArray(pt) && pt[0] === 'xy') {
                                const tp = transformPoint(numVal(pt[1]), numVal(pt[2]), sx, sy, ang, mirror);
                                wPts.push(tp);
                                pushBound(tp.x, tp.y);
                            }
                        }
                        if (wPts.length >= 2) {
                            const filled = getFillType(item) === 'outline' && wPts.length >= 3;
                            const d = `M ${wPts[0].x} ${wPts[0].y} ` + wPts.slice(1).map((p) => `L ${p.x} ${p.y}`).join(' ');
                            paths.push({ d, transform: null, filled });
                        }
                    } else if (ih === 'circle') {
                        const ctr = findChild(item, 'center');
                        const rad = findChild(item, 'radius');
                        if (!ctr || !rad) continue;
                        const r = numVal(rad[1]);
                        if (r <= 0) continue;
                        const wc = transformPoint(numVal(ctr[1]), numVal(ctr[2]), sx, sy, ang, mirror);
                        circles.push({ cx: wc.x, cy: wc.y, r, transform: null, filled: getFillType(item) === 'outline' });
                        pushBound(wc.x - r, wc.y - r);
                        pushBound(wc.x + r, wc.y + r);
                    } else if (ih === 'arc') {
                        const st = findChild(item, 'start');
                        const md = findChild(item, 'mid');
                        const ed = findChild(item, 'end');
                        if (!st || !md || !ed) continue;
                        const ws = transformPoint(numVal(st[1]), numVal(st[2]), sx, sy, ang, mirror);
                        const wm = transformPoint(numVal(md[1]), numVal(md[2]), sx, sy, ang, mirror);
                        const we = transformPoint(numVal(ed[1]), numVal(ed[2]), sx, sy, ang, mirror);
                        pushBound(ws.x, ws.y);
                        pushBound(wm.x, wm.y);
                        pushBound(we.x, we.y);
                        paths.push({
                            d: buildSvgArcPath(ws.x, ws.y, wm.x, wm.y, we.x, we.y),
                            transform: null,
                            filled: getFillType(item) === 'outline',
                        });
                    } else if (ih === 'pin') {
                        const pat = findChild(item, 'at');
                        const plenNode = findChild(item, 'length');
                        const pnameNode = findChild(item, 'name');
                        const pnumNode = findChild(item, 'number');
                        if (!pat) continue;
                        const lx = numVal(pat[1]), ly = numVal(pat[2]), pang = numVal(pat[3]);
                        const plen = plenNode ? numVal(plenNode[1]) : 0;
                        const ptype = typeof item[1] === 'string' ? item[1] : 'passive';
                        const pname = pnameNode && typeof pnameNode[1] === 'string' ? pnameNode[1] : '~';
                        const pnum = pnumNode && typeof pnumNode[1] === 'string' ? pnumNode[1] : '';

                        const wpOuter = transformPoint(lx, ly, sx, sy, ang, mirror);
                        const pRad = (pang * Math.PI) / 180;
                        const ix = lx + plen * Math.cos(pRad);
                        const iy = ly + plen * Math.sin(pRad);
                        const wpInner = transformPoint(ix, iy, sx, sy, ang, mirror);
                        if (plen > 0) {
                            lines.push({ x1: wpOuter.x, y1: wpOuter.y, x2: wpInner.x, y2: wpInner.y, transform: null });
                            pushBound(wpInner.x, wpInner.y);
                        }
                        pushBound(wpOuter.x, wpOuter.y);
                        if (isPowerOrFlag) {
                            const railName = val.trim() || (libId.startsWith('power:') ? libId.slice(6).trim() : '');
                            if (!isPwrFlag && railName) {
                                powerPins.push({ name: railName, x: wpOuter.x, y: wpOuter.y, ref });
                            }
                            pins.push({
                                ref,
                                pin: pnum,
                                pinName: pname,
                                pinType: ptype,
                                x: wpOuter.x,
                                y: wpOuter.y,
                                innerX: wpInner.x,
                                innerY: wpInner.y,
                            });
                            continue;
                        }
                        const pinPt: SchPinPoint = {
                            ref,
                            pin: pnum,
                            pinName: pname,
                            pinType: ptype,
                            x: wpOuter.x,
                            y: wpOuter.y,
                            innerX: wpInner.x,
                            innerY: wpInner.y,
                        };
                        pins.push(pinPt);
                        compPins.push(pinPt);
                    }
                }
            }

            if (!ref) continue;
            // For power symbols (+5V, VCC, GND, etc.), ensure the symbol origin and visible value label are comfortably clickable
            if (isPowerOrFlag) {
                pushBound(sx - 1.2, sy - 1.2);
                pushBound(sx + 1.2, sy + 1.2);
                const valProp = properties.find((p) => p.key === 'Value' && !p.hidden && p.text.trim().length > 0);
                if (valProp) {
                    const halfW = Math.max(1.4, (valProp.text.length * 0.95) / 2);
                    pushBound(valProp.x - halfW, valProp.y - 1.0);
                    pushBound(valProp.x + halfW, valProp.y + 1.0);
                }
            }
            if (!Number.isFinite(minX)) {
                minX = sx - 1.5; maxX = sx + 1.5; minY = sy - 1.5; maxY = sy + 1.5;
            }
            const prim: SchematicSymbolPrimitives = {
                reference: ref,
                value: val,
                libId,
                atX: sx,
                atY: sy,
                angle: ang,
                mirror,
                isPower: isPowerOrFlag,
                rects,
                lines,
                circles,
                paths,
                textPaths: [],
                pins,
                properties,
                minX,
                minY,
                maxX,
                maxY,
                cx: (minX + maxX) / 2,
                cy: (minY + maxY) / 2,
                width: Math.max(1, maxX - minX),
                height: Math.max(1, maxY - minY),
            };
            if (isPowerOrFlag) {
                powerPrimitives.push(prim);
            }
            const upper = ref.toUpperCase();
            const pList = symbolPrimitives.get(upper) || [];
            pList.push(prim);
            symbolPrimitives.set(upper, pList);

            const meta: ResolvedSchSymbolMeta = {
                reference: ref,
                value: val,
                footprint,
                libId,
                atX: sx,
                atY: sy,
                angle: ang,
                mirror,
                cx: prim.cx,
                cy: prim.cy,
                width: prim.width,
                height: prim.height,
                pins,
            };
            const mList = placedSymbols.get(upper) || [];
            mList.push(meta);
            placedSymbols.set(upper, mList);

            if (!isPowerOrFlag) {
                const existingComp = compSummaries.get(upper);
                if (!existingComp) {
                    compSummaries.set(upper, {
                        reference: ref,
                        value: val,
                        footprint,
                        lib_id: libId,
                        sheet_path: '/',
                        pins: pins.map((p) => ({ pin_num: p.pin, pin_name: p.pinName, pin_type: p.pinType, net_name: null })),
                    });
                } else {
                    for (const p of pins) {
                        existingComp.pins.push({ pin_num: p.pin, pin_name: p.pinName, pin_type: p.pinType, net_name: null });
                    }
                }
            }
        }
    }

    return {
        rawWires,
        junctions,
        labels,
        noConnects,
        symbolPrimitives,
        placedSymbols,
        powerPrimitives,
        compSummaries,
        compPins,
        powerPins,
        graphicRects,
        graphicTexts,
    };
}

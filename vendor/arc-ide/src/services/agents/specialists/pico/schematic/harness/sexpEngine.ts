/**
 * sexpEngine.ts — Lossless KiCad 9 .kicad_sch S-Expression Parser, Serializer,
 * lib_symbols Footprint Fallback Resolver, Pin Matrix Solver & Union-Find Netlist Engine.
 * Strictly < 500 lines. Zero mocks.
 */
export type SexpNode = string | SexpList;
export interface SexpList extends Array<SexpNode> {}
export interface SchPinDef {
    number: string;
    name: string;
    electricalType: string;
    localX: number;
    localY: number;
    angle: number;
    length: number;
    unit?: number;
}
export interface SchLibSymbolDef {
    libId: string;
    defaultFootprint: string;
    pins: SchPinDef[];
    bboxWidth: number;
    bboxHeight: number;
    bodyRects: Array<{ unit: number; corners: Array<[number, number]> }>;
}
export interface SchPlacedPin {
    ref: string;
    pinNumber: string;
    pinName: string;
    electricalType: string;
    wx: number;
    wy: number;
}
export interface SchPlacedSymbol {
    ref: string;
    value: string;
    libId: string;
    footprint: string;
    x: number;
    y: number;
    angle: number;
    mirrorX: boolean;
    mirrorY: boolean;
    unit: number;
    inBom: boolean;
    dnp: boolean;
    isPowerSymbol: boolean;
    bbox: { minX: number; minY: number; maxX: number; maxY: number };
    bodyRects: Array<SchPlacedSymbol['bbox']>;
    pins: SchPlacedPin[];
}
export interface SchWireSegment {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
}
export interface SchLabelItem {
    text: string;
    kind: 'label' | 'global_label' | 'hierarchical_label';
    x: number;
    y: number;
    angle: number;
}
export interface SchPointItem {
    x: number;
    y: number;
}
export interface SchBlockBox {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
}
export interface SchNetBucket {
    netName: string;
    powerRails: string[];
    pins: SchPlacedPin[];
    labels: string[];
    hasPwrFlag: boolean;
}
export interface ParsedSchematicModel {
    ast: SexpList;
    libSymbols: Map<string, SchLibSymbolDef>;
    symbols: SchPlacedSymbol[];
    wires: SchWireSegment[];
    labels: SchLabelItem[];
    junctions: SchPointItem[];
    noConnects: SchPointItem[];
    sheetPins: SchPointItem[];
    busEntries: SchWireSegment[];
    hasHierarchicalSheets: boolean;
    blockBoxes: SchBlockBox[];
    nets: Map<string, SchNetBucket>;
    pinToNetRoot: Map<string, string>;
}
export const SCH_GRID_MM = 1.27;
export function snapToSchematicGrid(val: number, gridMm: number = SCH_GRID_MM): number {
    return Number((Math.round(val / gridMm) * gridMm).toFixed(2));
}
export function isOnSchematicGrid(val: number, gridMm: number = SCH_GRID_MM, tol: number = 0.025): boolean {
    const ratio = val / gridMm;
    return Math.abs(ratio - Math.round(ratio)) <= tol;
}
export function isOnSubGrid25Mil(val: number, tol: number = 0.025): boolean {
    const ratio = val / 0.635;
    return Math.abs(ratio - Math.round(ratio)) <= tol;
}
export function coordKey(x: number, y: number): string {
    return `${(Math.round(x * 1000) / 1000).toFixed(3)},${(Math.round(y * 1000) / 1000).toFixed(3)}`;
}
export function parseSexp(text: string): SexpList {
    const root: SexpList = [];
    const stack: SexpList[] = [root];
    let i = 0;
    const len = text.length;
    while (i < len) {
        const ch = text[i];
        if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
            i++;
            continue;
        }
        if (ch === '(') {
            const list: SexpList = [];
            stack[stack.length - 1].push(list);
            stack.push(list);
            i++;
            continue;
        }
        if (ch === ')') {
            if (stack.length > 1) stack.pop();
            i++;
            continue;
        }
        if (ch === '"') {
            let s = '"';
            i++;
            while (i < len) {
                const c = text[i++];
                s += c;
                if (c === '\\' && i < len) s += text[i++];
                else if (c === '"') break;
            }
            stack[stack.length - 1].push(s);
            continue;
        }
        let token = '';
        while (i < len && !/[\s()"]/.test(text[i])) token += text[i++];
        if (token.length > 0) stack[stack.length - 1].push(token);
    }
    return (root[0] as SexpList) || [];
}
export function unquote(token: SexpNode | undefined): string {
    if (typeof token !== 'string') return '';
    return token.startsWith('"') && token.endsWith('"')
        ? token.slice(1, -1).replace(/\\"/g, '"')
        : token;
}
export function serializeSexp(node: SexpNode, indent: number = 0): string {
    if (typeof node === 'string') return node;
    if (node.length === 0) return '()';
    const head = typeof node[0] === 'string' ? node[0] : '';
    if (node.every((c) => typeof c === 'string') && node.length <= 6) {
        return `(${node.join(' ')})`;
    }
    const pad = '  '.repeat(indent);
    let firstLine = `(${head}`;
    let idx = 1;
    while (idx < node.length && typeof node[idx] === 'string') {
        firstLine += ` ${node[idx] as string}`;
        idx++;
    }
    const parts: string[] = [firstLine];
    for (; idx < node.length; idx++) {
        parts.push(`${pad}  ${serializeSexp(node[idx], indent + 1)}`);
    }
    return parts.join('\n') + ')';
}
export function findSublists(list: SexpList, headName: string): SexpList[] {
    const out: SexpList[] = [];
    for (let i = 1; i < list.length; i++) {
        const item = list[i];
        if (Array.isArray(item) && item[0] === headName) out.push(item);
    }
    return out;
}
export function transformPinToWorld(
    symX: number,
    symY: number,
    symAngleDeg: number,
    mirrorX: boolean,
    mirrorY: boolean,
    localX: number,
    localY: number
): { wx: number; wy: number } {
    const rad = ((symAngleDeg % 360) * Math.PI) / 180;
    const cosA = Math.round(Math.cos(rad));
    const sinA = Math.round(Math.sin(rad));
    let rx = localX * cosA - localY * sinA;
    let ry = localX * sinA + localY * cosA;
    if (mirrorY) rx = -rx;
    if (mirrorX) ry = -ry;
    return { wx: Number((symX + rx).toFixed(2)), wy: Number((symY - ry).toFixed(2)) };
}
class UnionFind {
    private parent = new Map<string, string>();
    find(x: string): string {
        if (!this.parent.has(x)) this.parent.set(x, x);
        let p = this.parent.get(x)!;
        if (p !== x) {
            p = this.find(p);
            this.parent.set(x, p);
        }
        return p;
    }
    union(a: string, b: string): void {
        const ra = this.find(a);
        const rb = this.find(b);
        if (ra !== rb) this.parent.set(rb, ra);
    }
}
export function extractSchematicGeometryAndNets(sexpText: string): ParsedSchematicModel {
    const ast = parseSexp(sexpText);
    const rawLibNodes = new Map<string, SexpList>();
    const libSymbols = new Map<string, SchLibSymbolDef>();
    const libSymSec = findSublists(ast, 'lib_symbols')[0];
    if (libSymSec) {
        for (const symDef of findSublists(libSymSec, 'symbol')) {
            rawLibNodes.set(unquote(symDef[1]), symDef);
        }
        for (const [libId, symDef] of rawLibNodes.entries()) {
            const pins: SchPinDef[] = [];
            const bodyRects: SchLibSymbolDef['bodyRects'] = [];
            let maxAbsX = 2.54;
            let maxAbsY = 2.54;
            let defaultFootprint = '';
            for (const prop of findSublists(symDef, 'property')) {
                if (unquote(prop[1]) === 'Footprint') {
                    defaultFootprint = unquote(prop[2]).trim();
                }
            }
            const collectSubSymbol = (sub: SexpList) => {
                const variant = unquote(sub[1]).match(/_(\d+)_(\d+)$/);
                for (const rect of findSublists(sub, 'rectangle')) {
                    const s = findSublists(rect, 'start')[0];
                    const e = findSublists(rect, 'end')[0];
                    if (s && e) {
                        const [x1, y1, x2, y2] = [s[1], s[2], e[1], e[2]].map(Number);
                        if ((!variant || Number(variant[2]) <= 1) && [x1, y1, x2, y2].every(Number.isFinite)) {
                            bodyRects.push({ unit: Number(variant?.[1] || 0), corners: [[x1, y1], [x1, y2], [x2, y1], [x2, y2]] });
                        }
                        maxAbsX = Math.max(maxAbsX, Math.abs(Number(s[1]) || 0), Math.abs(Number(e[1]) || 0));
                        maxAbsY = Math.max(maxAbsY, Math.abs(Number(s[2]) || 0), Math.abs(Number(e[2]) || 0));
                    }
                }
                for (const pNode of findSublists(sub, 'pin')) {
                    const atNode = findSublists(pNode, 'at')[0];
                    const lenNode = findSublists(pNode, 'length')[0];
                    const nameNode = findSublists(pNode, 'name')[0];
                    const numNode = findSublists(pNode, 'number')[0];
                    const lx = Number(atNode?.[1] || 0);
                    const ly = Number(atNode?.[2] || 0);
                    pins.push({
                        number: unquote(numNode?.[1]),
                        name: unquote(nameNode?.[1]),
                        electricalType: String(pNode[1] || 'passive'),
                        localX: lx,
                        localY: ly,
                        angle: Number(atNode?.[3] || 0),
                        length: Number(lenNode?.[1] || 2.54),
                    });
                    maxAbsX = Math.max(maxAbsX, Math.abs(lx));
                    maxAbsY = Math.max(maxAbsY, Math.abs(ly));
                }
            };
            collectSubSymbol(symDef);
            for (const sub of findSublists(symDef, 'symbol')) collectSubSymbol(sub);
            // Fallback to (extends "...") parent symbol for inherited pins or default Footprint
            const extNode = findSublists(symDef, 'extends')[0];
            if (extNode) {
                const parentRaw = unquote(extNode[1]);
                const prefix = libId.includes(':') ? libId.split(':')[0] : '';
                const parentNode =
                    rawLibNodes.get(parentRaw) || (prefix ? rawLibNodes.get(`${prefix}:${parentRaw}`) : undefined);
                if (parentNode) {
                    if (!defaultFootprint) {
                        for (const prop of findSublists(parentNode, 'property')) {
                            if (unquote(prop[1]) === 'Footprint') defaultFootprint = unquote(prop[2]).trim();
                        }
                    }
                    if (pins.length === 0) {
                        collectSubSymbol(parentNode);
                        for (const sub of findSublists(parentNode, 'symbol')) collectSubSymbol(sub);
                    }
                }
            }
            const defObj = {
                libId,
                defaultFootprint,
                pins,
                bodyRects,
                bboxWidth: Number((maxAbsX * 2).toFixed(2)),
                bboxHeight: Number((maxAbsY * 2).toFixed(2)),
            };
            libSymbols.set(libId, defObj);
            if (libId.includes(':')) {
                const shortName = libId.split(':').pop()!;
                if (!libSymbols.has(shortName)) libSymbols.set(shortName, defObj);
            }
        }
    }
    const symbols: SchPlacedSymbol[] = [];
    for (const symNode of findSublists(ast, 'symbol')) {
        const libIdNode = findSublists(symNode, 'lib_id')[0];
        if (!libIdNode) continue;
        const libId = unquote(libIdNode[1]);
        const atNode = findSublists(symNode, 'at')[0];
        const x = Number(atNode?.[1] || 0);
        const y = Number(atNode?.[2] || 0);
        const angle = Number(atNode?.[3] || 0);
        const mirrorNode = findSublists(symNode, 'mirror')[0];
        const mirrorX = mirrorNode ? mirrorNode.includes('x') : false;
        const mirrorY = mirrorNode ? mirrorNode.includes('y') : false;
        let ref = '';
        let value = '';
        let footprint = '';
        for (const prop of findSublists(symNode, 'property')) {
            const pKey = unquote(prop[1]);
            const pVal = unquote(prop[2]);
            if (pKey === 'Reference') ref = pVal;
            else if (pKey === 'Value') value = pVal;
            else if (pKey === 'Footprint') footprint = pVal.trim();
        }
        const libDef = libSymbols.get(libId) || (libId.includes(':') ? libSymbols.get(libId.split(':').pop()!) : undefined);
        // Critical fix: fallback to embedded lib_symbols Footprint when instance Footprint property is ""
        if (!footprint && libDef?.defaultFootprint) {
            footprint = libDef.defaultFootprint;
        }
        const isPowerSymbol =
            libId.startsWith('power:') ||
            ref.startsWith('#PWR') ||
            ref.startsWith('#FLG') ||
            symNode.some((n) => Array.isArray(n) && n[0] === 'power');
        const placedPins: SchPlacedPin[] = (libDef?.pins || []).map((p) => {
            const { wx, wy } = transformPinToWorld(x, y, angle, mirrorX, mirrorY, p.localX, p.localY);
            return { ref, pinNumber: p.number, pinName: p.name, electricalType: p.electricalType, wx, wy };
        });
        const halfW = (libDef ? libDef.bboxWidth : 5.08) / 2;
        const halfH = (libDef ? libDef.bboxHeight : 5.08) / 2;
        const rotSwap = Math.abs(angle % 180) === 90;
        const bw = rotSwap ? halfH : halfW;
        const bh = rotSwap ? halfW : halfH;
        const unit = Number(findSublists(symNode, 'unit')[0]?.[1] || 1);
        const bodyRects = (libDef?.bodyRects || []).filter((rect) => rect.unit === 0 || rect.unit === unit).map(({ corners }) => {
            const points = corners.map(([lx, ly]) => transformPinToWorld(x, y, angle, mirrorX, mirrorY, lx, ly));
            const xs = points.map((p) => p.wx);
            const ys = points.map((p) => p.wy);
            return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
        });
        symbols.push({
            ref,
            value,
            libId,
            footprint,
            x,
            y,
            angle,
            mirrorX,
            mirrorY,
            unit,
            inBom: unquote(findSublists(symNode, 'in_bom')[0]?.[1] || 'yes') !== 'no',
            dnp: unquote(findSublists(symNode, 'dnp')[0]?.[1] || 'no') === 'yes',
            isPowerSymbol,
            bbox: { minX: x - bw, minY: y - bh, maxX: x + bw, maxY: y + bh },
            bodyRects,
            pins: placedPins,
        });
    }
    const wires: SchWireSegment[] = [];
    for (const wNode of findSublists(ast, 'wire')) {
        const ptsNode = findSublists(wNode, 'pts')[0];
        const xys = ptsNode ? findSublists(ptsNode, 'xy') : [];
        for (let i = 0; i + 1 < xys.length; i++) {
            const x1 = Number(xys[i][1] || 0);
            const y1 = Number(xys[i][2] || 0);
            const x2 = Number(xys[i + 1][1] || 0);
            const y2 = Number(xys[i + 1][2] || 0);
            if (Math.hypot(x2 - x1, y2 - y1) > 1e-4) {
                wires.push({ x1, y1, x2, y2 });
            }
        }
    }
    const sheetNodes = findSublists(ast, 'sheet');
    const hasHierarchicalSheets = sheetNodes.length > 0;
    const sheetPins: SchPointItem[] = [];
    for (const sh of sheetNodes) {
        for (const sp of findSublists(sh, 'pin')) {
            const at = findSublists(sp, 'at')[0];
            if (at) sheetPins.push({ x: Number(at[1] || 0), y: Number(at[2] || 0) });
        }
    }
    const busEntries: SchWireSegment[] = [];
    for (const be of findSublists(ast, 'bus_entry')) {
        const at = findSublists(be, 'at')[0];
        const sz = findSublists(be, 'size')[0];
        if (at && sz) {
            const bx = Number(at[1] || 0);
            const by = Number(at[2] || 0);
            busEntries.push({ x1: bx, y1: by, x2: bx + Number(sz[1] || 0), y2: by + Number(sz[2] || 0) });
        }
    }
    const labels: SchLabelItem[] = [];
    for (const kind of ['label', 'global_label', 'hierarchical_label'] as const) {
        for (const lNode of findSublists(ast, kind)) {
            const atNode = findSublists(lNode, 'at')[0];
            labels.push({
                text: unquote(lNode[1]),
                kind,
                x: Number(atNode?.[1] || 0),
                y: Number(atNode?.[2] || 0),
                angle: Number(atNode?.[3] || 0),
            });
        }
    }
    const junctions: SchPointItem[] = findSublists(ast, 'junction').map((j) => {
        const at = findSublists(j, 'at')[0];
        return { x: Number(at?.[1] || 0), y: Number(at?.[2] || 0) };
    });
    const noConnects: SchPointItem[] = findSublists(ast, 'no_connect').map((nc) => {
        const at = findSublists(nc, 'at')[0];
        return { x: Number(at?.[1] || 0), y: Number(at?.[2] || 0) };
    });
    const blockBoxes: SchBlockBox[] = [];
    for (const rect of findSublists(ast, 'rectangle')) {
        const s = findSublists(rect, 'start')[0];
        const e = findSublists(rect, 'end')[0];
        if (s && e) {
            const x1 = Number(s[1] || 0);
            const y1 = Number(s[2] || 0);
            const x2 = Number(e[1] || 0);
            const y2 = Number(e[2] || 0);
            blockBoxes.push({ minX: Math.min(x1, x2), minY: Math.min(y1, y2), maxX: Math.max(x1, x2), maxY: Math.max(y1, y2) });
        }
    }
    const uf = new UnionFind();
    const allCoords = new Map<string, { x: number; y: number }>();
    const registerPt = (x: number, y: number): string => {
        const k = coordKey(x, y);
        allCoords.set(k, { x, y });
        uf.find(k);
        return k;
    };
    for (const w of wires) uf.union(registerPt(w.x1, w.y1), registerPt(w.x2, w.y2));
    for (const sym of symbols) {
        for (const p of sym.pins) {
            const pk = registerPt(p.wx, p.wy);
            if (sym.isPowerSymbol && sym.value !== 'PWR_FLAG') uf.union(pk, `PWR:${sym.value}`);
        }
    }
    const powerNames = new Set(symbols.filter((sym) => sym.isPowerSymbol && sym.value !== 'PWR_FLAG')
        .map((sym) => sym.value));
    for (const l of labels) {
        const isGlobalPower = l.kind === 'global_label' && powerNames.has(l.text);
        uf.union(registerPt(l.x, l.y), `${isGlobalPower ? 'PWR' : 'NET'}:${l.text}`);
    }
    for (const j of junctions) registerPt(j.x, j.y);
    for (const sp of sheetPins) registerPt(sp.x, sp.y);
    for (const be of busEntries) uf.union(registerPt(be.x1, be.y1), registerPt(be.x2, be.y2));
    const ptsArr = Array.from(allCoords.entries());
    for (const w of wires) {
        const minX = Math.min(w.x1, w.x2) - 0.01;
        const maxX = Math.max(w.x1, w.x2) + 0.01;
        const minY = Math.min(w.y1, w.y2) - 0.01;
        const maxY = Math.max(w.y1, w.y2) + 0.01;
        const isHoriz = Math.abs(w.y1 - w.y2) < 0.02;
        const isVert = Math.abs(w.x1 - w.x2) < 0.02;
        const wk = coordKey(w.x1, w.y1);
        for (const [pk, pt] of ptsArr) {
            if (isHoriz && Math.abs(pt.y - w.y1) < 0.02 && pt.x >= minX && pt.x <= maxX) uf.union(wk, pk);
            else if (isVert && Math.abs(pt.x - w.x1) < 0.02 && pt.y >= minY && pt.y <= maxY) uf.union(wk, pk);
        }
    }
    const nets = new Map<string, SchNetBucket>();
    const pinToNetRoot = new Map<string, string>();
    for (const sym of symbols) {
        for (const p of sym.pins) {
            const root = uf.find(coordKey(p.wx, p.wy));
            pinToNetRoot.set(`${sym.ref}.${p.pinNumber}`, root);
            if (!nets.has(root)) nets.set(root, { netName: root, powerRails: [], pins: [], labels: [], hasPwrFlag: false });
            const bucket = nets.get(root)!;
            bucket.pins.push(p);
            if (sym.isPowerSymbol) {
                if (sym.value === 'PWR_FLAG' || sym.libId === 'power:PWR_FLAG') bucket.hasPwrFlag = true;
                else {
                    if (!bucket.powerRails.includes(sym.value)) bucket.powerRails.push(sym.value);
                    if (!bucket.labels.includes(sym.value)) {
                        bucket.labels.push(sym.value);
                        bucket.netName = bucket.powerRails.length > 1 ? bucket.powerRails.join('/') : sym.value;
                    }
                }
            }
        }
    }
    for (const l of labels) {
        const root = uf.find(coordKey(l.x, l.y));
        if (!nets.has(root)) nets.set(root, { netName: l.text, powerRails: [], pins: [], labels: [l.text], hasPwrFlag: false });
        else {
            const b = nets.get(root)!;
            if (!b.labels.includes(l.text)) b.labels.push(l.text);
            if (b.netName.startsWith('0') || b.netName.includes(',')) b.netName = l.text;
        }
    }
    return { ast, libSymbols, symbols, wires, labels, junctions, noConnects, sheetPins, busEntries, hasHierarchicalSheets, blockBoxes, nets, pinToNetRoot };
}

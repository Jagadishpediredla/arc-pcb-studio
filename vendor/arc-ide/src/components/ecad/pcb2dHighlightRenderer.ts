import type { PcbBoardBounds, PcbFootprintMeta } from '../../stores/ecadStore';
import type { RefLabelBox, SvgViewBox } from './svgCanvasUtils';

export interface ResolvedPcbPad {
    number?: string;
    kind?: string;
    shape: string;
    x: number;
    y: number;
    w?: number;
    h?: number;
    width?: number;
    height?: number;
    angle: number;
    roundrectRatio?: number;
    drill: number;
    layers?: string[];
}

export type OutlineTier = 'crtyd' | 'silk' | 'fab';

export type ResolvedPcbOutline =
    | { kind: 'line'; x1: number; y1: number; x2: number; y2: number; tier: OutlineTier }
    | { kind: 'circle'; cx: number; cy: number; r: number; tier: OutlineTier }
    | { kind: 'arc'; x1: number; y1: number; mx: number; my: number; x2: number; y2: number; tier: OutlineTier }
    | { kind: 'poly'; pts: Array<[number, number]>; tier: OutlineTier };

export interface ResolvedPcbBodyBox {
    cx: number;
    cy: number;
    width: number;
    height: number;
    angle: number;
    shape: 'rect' | 'circle';
    radius?: number;
}

export interface ResolvedPcbComponentBox {
    reference: string;
    value: string;
    side: 'top' | 'bottom';
    cx: number;
    cy: number;
    width: number;
    height: number;
    rotation?: number;
    bodyBox?: ResolvedPcbBodyBox;
    pads: ResolvedPcbPad[];
    outlines: ResolvedPcbOutline[];
}

export function isConnectingPad(pad: Pick<ResolvedPcbPad, "number" | "kind" | "layers">): boolean {
    if (pad.layers && pad.layers.length > 0) {
        const hasCopper = pad.layers.some((l) => /\.Cu$/i.test(l));
        if (!hasCopper && !pad.number) return false;
    }
    return true;
}

export interface ComponentPadLayerResolution {
    side: 'top' | 'bottom';
    /** Primary copper layer containing component soldering pads & copper traces ('F.Cu' or 'B.Cu') */
    primaryCopperLayer: string;
    /** Solder mask opening layer ('F.Mask' or 'B.Mask') */
    solderMaskLayer: string;
    /** Solder paste stencil layer ('F.Paste' or 'B.Paste') */
    solderPasteLayer: string;
    /** Component silkscreen outline/reference layer ('F.SilkS' / 'F.Silkscreen' or 'B.SilkS' / 'B.Silkscreen') */
    silkscreenLayer: string;
    /** Board perimeter outline layer ('Edge.Cuts') */
    outlineLayer: string;
    /** Ordered layers relevant to inspecting this component's pads & traces */
    activeSideLayers: string[];
}

const KICAD_LAYER_ALIAS_GROUPS: string[][] = [
    ['F.Cu'],
    ['B.Cu'],
    ['In1.Cu'],
    ['In2.Cu'],
    ['In3.Cu'],
    ['In4.Cu'],
    ['In5.Cu'],
    ['In6.Cu'],
    ['F.SilkS', 'F.Silkscreen'],
    ['B.SilkS', 'B.Silkscreen'],
    ['F.Mask'],
    ['B.Mask'],
    ['F.Paste'],
    ['B.Paste'],
    ['F.Adhes', 'F.Adhesive'],
    ['B.Adhes', 'B.Adhesive'],
    ['F.CrtYd', 'F.Courtyard'],
    ['B.CrtYd', 'B.Courtyard'],
    ['F.Fab'],
    ['B.Fab'],
    ['Edge.Cuts'],
    ['Margin'],
    ['Dwgs.User', 'User.Drawings'],
    ['Cmts.User', 'User.Comments'],
    ['Eco1.User', 'User.Eco1'],
    ['Eco2.User', 'User.Eco2'],
];

function canonicalizeLayerToken(rawSuffix: string, knownLayers: string[]): string | null {
    const dotted = rawSuffix.replace(/_/g, '.').trim();
    if (!dotted) return null;

    // 1. Direct case-insensitive match against known project layers
    const directKnown = knownLayers.find(
        (l) => l.toLowerCase() === dotted.toLowerCase() || l.replace(/\./g, '_').toLowerCase() === rawSuffix.toLowerCase()
    );
    if (directKnown) return directKnown;

    // 2. Match via KiCad 6/7/8/9 alias groups
    for (const group of KICAD_LAYER_ALIAS_GROUPS) {
        const matchesGroup = group.some(
            (alias) =>
                alias.toLowerCase() === dotted.toLowerCase() ||
                alias.replace(/\./g, '_').toLowerCase() === rawSuffix.toLowerCase()
        );
        if (matchesGroup) {
            const preferredKnown = knownLayers.find((k) =>
                group.some((alias) => alias.toLowerCase() === k.toLowerCase())
            );
            return preferredKnown || group[0]!;
        }
    }

    if (/^In\d+\.Cu$/i.test(dotted)) {
        const knownInner = knownLayers.find((k) => k.toLowerCase() === dotted.toLowerCase());
        return knownInner || dotted;
    }

    return null;
}

/**
 * Extracts the canonical KiCad layer name from a multi-layer SVG export filename
 * such as `StickHub-F_Cu.svg` -> `F.Cu`, `StickHub-B_Cu.svg` -> `B.Cu`, `StickHub-Edge_Cuts.svg` -> `Edge.Cuts`.
 */
export function inferCanonicalLayerFromSvgPath(filePath: string, knownLayers: string[] = []): string | null {
    const fileName = filePath.split(/[\\/]/).pop() || '';
    const stem = fileName.replace(/\.svg$/i, '');
    if (!stem) return null;

    // Try matching the suffix after the last `-` (standard `<pcb_stem>-<Layer_Name>.svg`)
    const dashIdx = stem.lastIndexOf('-');
    if (dashIdx >= 0 && dashIdx + 1 < stem.length) {
        const suffix = stem.slice(dashIdx + 1);
        const matched = canonicalizeLayerToken(suffix, knownLayers);
        if (matched) return matched;
    }

    return canonicalizeLayerToken(stem, knownLayers);
}

/**
 * Ensures `named_layers` always maps each canonical KiCad layer name (`F.Cu`, `B.Cu`, `Edge.Cuts`, etc.)
 * to its matching `<board>-<Layer_Name>.svg` file, healing any scrambled layer order from cached manifests.
 */
export function normalizeNamedLayerMap(
    namedLayers: Record<string, string> | undefined | null,
    artifactPaths?: string[],
    knownLayers?: string[]
): Record<string, string> {
    const rawMap = namedLayers || {};
    const entries = Object.entries(rawMap);
    const known = Array.from(
        new Set([
            ...(knownLayers || []),
            ...entries.map(([k]) => k),
        ])
    );

    const allPaths = Array.from(
        new Set([
            ...entries.map(([, v]) => v).filter(Boolean),
            ...(artifactPaths || []).filter(Boolean),
        ])
    );

    const byInferredLayer = new Map<string, string>();
    for (const filePath of allPaths) {
        const inferred = inferCanonicalLayerFromSvgPath(filePath, known);
        if (inferred) {
            byInferredLayer.set(inferred, filePath);
        }
    }

    // If filenames clearly identify layers, build a clean canonical map
    if (byInferredLayer.size > 0) {
        const normalized: Record<string, string> = {};
        for (const [layerName, filePath] of byInferredLayer.entries()) {
            normalized[layerName] = filePath;
        }
        // Preserve any entries whose paths did not use `-<Layer>.svg` suffixes
        for (const [k, v] of entries) {
            if (!normalized[k] && !inferCanonicalLayerFromSvgPath(v, known)) {
                normalized[k] = v;
            }
        }
        return normalized;
    }

    return { ...rawMap };
}

/**
 * Resolves the exact KiCad PCB layers that contain the soldering pads, solder mask openings,
 * solder paste, and copper traces for a Top (`F.Cu`) or Bottom (`B.Cu`) component.
 */
export function resolveComponentPadLayers(
    side: 'top' | 'bottom',
    availableLayers: string[] = []
): ComponentPadLayerResolution {
    const isBottom = side === 'bottom';
    const findLayer = (candidates: string[], fallback: string): string => {
        for (const c of candidates) {
            const found = availableLayers.find((l) => l.toLowerCase() === c.toLowerCase());
            if (found) return found;
        }
        return fallback;
    };

    const primaryCopperLayer = findLayer(isBottom ? ['B.Cu'] : ['F.Cu'], isBottom ? 'B.Cu' : 'F.Cu');
    const solderMaskLayer = findLayer(isBottom ? ['B.Mask'] : ['F.Mask'], isBottom ? 'B.Mask' : 'F.Mask');
    const solderPasteLayer = findLayer(isBottom ? ['B.Paste'] : ['F.Paste'], isBottom ? 'B.Paste' : 'F.Paste');
    const silkscreenLayer = findLayer(
        isBottom ? ['B.SilkS', 'B.Silkscreen'] : ['F.SilkS', 'F.Silkscreen'],
        isBottom ? 'B.SilkS' : 'F.SilkS'
    );
    const outlineLayer = findLayer(['Edge.Cuts'], 'Edge.Cuts');

    const candidates = [primaryCopperLayer, silkscreenLayer, solderMaskLayer, solderPasteLayer, outlineLayer];
    const activeSideLayers =
        availableLayers.length > 0
            ? candidates.filter((c, idx) => candidates.indexOf(c) === idx && availableLayers.includes(c))
            : candidates;

    return {
        side,
        primaryCopperLayer,
        solderMaskLayer,
        solderPasteLayer,
        silkscreenLayer,
        outlineLayer,
        activeSideLayers,
    };
}

export function extractSvgPhysicalWidthMm(svgText: string | undefined): number | null {
    if (!svgText) return null;
    const head = svgText.slice(0, 1200);
    const svgTag = /<svg\b([^>]*)>/i.exec(head)?.[1];
    if (!svgTag) return null;
    const m = /\bwidth\s*=\s*["']\s*([+-]?\d*\.?\d+(?:[eE][+-]?\d+)?)\s*(mm|cm|in|px|pt)?\s*["']/i.exec(svgTag);
    if (!m) return null;
    const val = parseFloat(m[1]!);
    if (!Number.isFinite(val) || val <= 0) return null;
    const unit = (m[2] || '').toLowerCase();
    if (unit === 'mm') return val;
    if (unit === 'cm') return val * 10;
    if (unit === 'in') return val * 25.4;
    if (unit === 'pt') return (val * 25.4) / 72;
    return null;
}

function classifyOutlineTier(layer: string): OutlineTier {
    const l = layer.toLowerCase();
    if (l.includes('crtyd') || l.includes('courtyard')) return 'crtyd';
    if (l.includes('silk')) return 'silk';
    return 'fab';
}

export interface BoardToSvgTransform {
    scale: number;
    offsetX: number;
    offsetY: number;
}

export interface SvgBoundsBox {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
}

/**
 * Extracts tight geometry bounds from KiCad's Edge.Cuts SVG (`<path>`, `<circle>`,
 * `<ellipse>`, `<rect>`, `<polyline>`, `<polygon>`), accurately skipping arc radii/flags
 * and full-canvas background rects so asymmetric SVG margins align pixel-for-pixel.
 */
export function extractSvgEdgeCutsBounds(svgText: string | undefined, vb?: SvgViewBox): SvgBoundsBox | null {
    if (!svgText) return null;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    const expand = (x: number, y: number) => {
        if (!Number.isFinite(x) || !Number.isFinite(y)) return;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
    };

    // Parse <path d="..."> properly so SVG `A rx ry rot large sweep x y` parameters aren't mistaken for points.
    const pathRe = /<path\b[^>]*\bd\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
    const tokenRe = /([MLHVCSQTAZmlhvcsqtaz])|([-+]?(?:\d*\.\d+|\d+)(?:[eE][-+]?\d+)?)/g;
    let pm: RegExpExecArray | null;
    while ((pm = pathRe.exec(svgText)) !== null) {
        const d = pm[1] ?? pm[2] ?? '';
        const tokens: Array<string | number> = [];
        tokenRe.lastIndex = 0;
        let tm: RegExpExecArray | null;
        while ((tm = tokenRe.exec(d)) !== null) {
            if (tm[1]) tokens.push(tm[1]);
            else if (tm[2]) tokens.push(parseFloat(tm[2]));
        }

        let i = 0;
        let cmd = '';
        let cx = 0;
        let cy = 0;
        let sx = 0;
        let sy = 0;
        const nextNum = (): number | null => {
            if (i < tokens.length && typeof tokens[i] === 'number') {
                return tokens[i++] as number;
            }
            return null;
        };

        while (i < tokens.length) {
            if (typeof tokens[i] === 'string') {
                cmd = tokens[i++] as string;
                if (cmd === 'Z' || cmd === 'z') {
                    cx = sx;
                    cy = sy;
                    continue;
                }
            }
            if (!cmd) {
                i++;
                continue;
            }

            if (cmd === 'M' || cmd === 'm' || cmd === 'L' || cmd === 'l' || cmd === 'T' || cmd === 't') {
                const x = nextNum();
                const y = nextNum();
                if (x === null || y === null) break;
                const isRel = cmd === cmd.toLowerCase();
                cx = isRel ? cx + x : x;
                cy = isRel ? cy + y : y;
                if (cmd === 'M' || cmd === 'm') {
                    sx = cx;
                    sy = cy;
                    cmd = cmd === 'm' ? 'l' : 'L';
                }
                expand(cx, cy);
            } else if (cmd === 'H' || cmd === 'h') {
                const x = nextNum();
                if (x === null) break;
                cx = cmd === 'h' ? cx + x : x;
                expand(cx, cy);
            } else if (cmd === 'V' || cmd === 'v') {
                const y = nextNum();
                if (y === null) break;
                cy = cmd === 'v' ? cy + y : y;
                expand(cx, cy);
            } else if (cmd === 'C' || cmd === 'c') {
                const nums = [nextNum(), nextNum(), nextNum(), nextNum(), nextNum(), nextNum()];
                if (nums.some((n) => n === null)) break;
                const [x1, y1, x2, y2, x, y] = nums as number[];
                const isRel = cmd === 'c';
                expand(isRel ? cx + x1 : x1, isRel ? cy + y1 : y1);
                expand(isRel ? cx + x2 : x2, isRel ? cy + y2 : y2);
                cx = isRel ? cx + x : x;
                cy = isRel ? cy + y : y;
                expand(cx, cy);
            } else if (cmd === 'S' || cmd === 's' || cmd === 'Q' || cmd === 'q') {
                const nums = [nextNum(), nextNum(), nextNum(), nextNum()];
                if (nums.some((n) => n === null)) break;
                const [x1, y1, x, y] = nums as number[];
                const isRel = cmd === 's' || cmd === 'q';
                expand(isRel ? cx + x1 : x1, isRel ? cy + y1 : y1);
                cx = isRel ? cx + x : x;
                cy = isRel ? cy + y : y;
                expand(cx, cy);
            } else if (cmd === 'A' || cmd === 'a') {
                const nums = [nextNum(), nextNum(), nextNum(), nextNum(), nextNum(), nextNum(), nextNum()];
                if (nums.some((n) => n === null)) break;
                const [rawRx, rawRy, _rot, largeArc, sweepFlag, x, y] = nums as number[];
                const isRel = cmd === 'a';
                const ex = isRel ? cx + x : x;
                const ey = isRel ? cy + y : y;
                expand(cx, cy);
                expand(ex, ey);
                const rx = Math.abs(rawRx);
                const ry = Math.abs(rawRy);
                if (rx > 0 && Math.abs(rx - ry) < 1e-3 && (cx !== ex || cy !== ey)) {
                    const dx2 = (cx - ex) * 0.5;
                    const dy2 = (cy - ey) * 0.5;
                    const dSq = dx2 * dx2 + dy2 * dy2;
                    const rEff = Math.max(rx, Math.sqrt(dSq));
                    const factor = Math.sqrt(Math.max(0, (rEff * rEff - dSq) / Math.max(dSq, 1e-12)));
                    const sign = (largeArc ? 1 : 0) === (sweepFlag ? 1 : 0) ? -1 : 1;
                    const mx = (cx + ex) * 0.5;
                    const my = (cy + ey) * 0.5;
                    const acx = mx + sign * factor * dy2;
                    const acy = my + sign * factor * -dx2;
                    const twoPi = Math.PI * 2;
                    const normA = (a: number) => ((a % twoPi) + twoPi) % twoPi;
                    const a1 = normA(Math.atan2(cy - acy, cx - acx));
                    const a2 = normA(Math.atan2(ey - acy, ex - acx));
                    const sweepAbs = sweepFlag
                        ? (largeArc && normA(a2 - a1) < Math.PI ? normA(a2 - a1) + twoPi : normA(a2 - a1))
                        : (largeArc && normA(a1 - a2) < Math.PI ? normA(a1 - a2) + twoPi : normA(a1 - a2));
                    for (const card of [0, Math.PI * 0.5, Math.PI, Math.PI * 1.5]) {
                        const dist = sweepFlag ? normA(card - a1) : normA(a1 - card);
                        if (dist <= sweepAbs + 1e-6) {
                            expand(acx + rEff * Math.cos(card), acy + rEff * Math.sin(card));
                        }
                    }
                }
                cx = ex;
                cy = ey;
            } else {
                i++;
            }
        }
    }

    const numAttr = (tag: string, name: string): number | null => {
        const m = new RegExp(`\\b${name}\\s*=\\s*["']\\s*([-+]?(?:\\d*\\.\\d+|\\d+))`, 'i').exec(tag);
        return m ? parseFloat(m[1]!) : null;
    };

    const circleRe = /<circle\b([^>]*)>/gi;
    let cm: RegExpExecArray | null;
    while ((cm = circleRe.exec(svgText)) !== null) {
        const cx = numAttr(cm[1]!, 'cx');
        const cy = numAttr(cm[1]!, 'cy');
        const r = numAttr(cm[1]!, 'r') ?? 0;
        if (cx !== null && cy !== null) {
            expand(cx - r, cy - r);
            expand(cx + r, cy + r);
        }
    }

    const rectRe = /<rect\b([^>]*)>/gi;
    let rm: RegExpExecArray | null;
    while ((rm = rectRe.exec(svgText)) !== null) {
        const x = numAttr(rm[1]!, 'x') ?? 0;
        const y = numAttr(rm[1]!, 'y') ?? 0;
        const w = numAttr(rm[1]!, 'width') ?? 0;
        const h = numAttr(rm[1]!, 'height') ?? 0;
        if (w <= 0 || h <= 0) continue;
        // Skip full-viewport background rects if present
        if (vb && w >= vb.width * 0.98 && h >= vb.height * 0.98) continue;
        expand(x, y);
        expand(x + w, y + h);
    }

    const polyRe = /<(?:polyline|polygon)\b[^>]*\bpoints\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
    let pym: RegExpExecArray | null;
    while ((pym = polyRe.exec(svgText)) !== null) {
        const pts = (pym[1] ?? pym[2] ?? '').match(/[-+]?(?:\d*\.\d+|\d+)(?:[eE][-+]?\d+)?/g);
        if (!pts) continue;
        for (let k = 0; k + 1 < pts.length; k += 2) {
            expand(parseFloat(pts[k]!), parseFloat(pts[k + 1]!));
        }
    }

    if (!Number.isFinite(minX) || !Number.isFinite(minY) || maxX <= minX || maxY <= minY) {
        return null;
    }
    return { minX, minY, maxX, maxY };
}

export function computeBoardToSvgTransform(
    fps: PcbFootprintMeta[],
    vb: SvgViewBox,
    boardBounds: PcbBoardBounds | null | undefined,
    sampleSvgText: string | undefined,
    refLabels: Map<string, Array<RefLabelBox & { side: 'top' | 'bottom' }>>,
    edgeCutsSvgText?: string
): BoardToSvgTransform {
    const physicalW = extractSvgPhysicalWidthMm(sampleSvgText || edgeCutsSvgText);
    const svgEdge = extractSvgEdgeCutsBounds(edgeCutsSvgText, vb);
    if (boardBounds && boardBounds.max_x > boardBounds.min_x && boardBounds.max_y > boardBounds.min_y) {
        const bW = boardBounds.max_x - boardBounds.min_x;
        const bH = boardBounds.max_y - boardBounds.min_y;
        const bCx = (boardBounds.min_x + boardBounds.max_x) * 0.5;
        const bCy = (boardBounds.min_y + boardBounds.max_y) * 0.5;

        let scale = 1.0;
        if (physicalW && physicalW > 0) {
            scale = vb.width / physicalW;
        } else if (Math.abs(vb.width - bW) < 2.5 && Math.abs(vb.height - bH) < 2.5) {
            scale = 1.0;
        } else {
            scale = (vb.width / bW + vb.height / bH) * 0.5;
        }

        // Exact pin-pointing: align .kicad_pcb Edge.Cuts directly onto Edge.Cuts SVG geometry bounds.
        // KiCad SVGs expand the viewBox asymmetrically around overhanging components/silkscreen, so
        // Edge.Cuts is generally NOT centered in the SVG viewBox.
        if (svgEdge) {
            const sxRatio = (svgEdge.maxX - svgEdge.minX) / bW;
            const syRatio = (svgEdge.maxY - svgEdge.minY) / bH;
            if (sxRatio > 0 && syRatio > 0 && Math.abs(sxRatio - syRatio) / Math.max(sxRatio, syRatio) < 0.08) {
                const effScale = physicalW && physicalW > 0 ? scale : (sxRatio + syRatio) * 0.5;
                return {
                    scale: effScale,
                    offsetX: 0.5 * ((svgEdge.minX - boardBounds.min_x * effScale) + (svgEdge.maxX - boardBounds.max_x * effScale)),
                    offsetY: 0.5 * ((svgEdge.minY - boardBounds.min_y * effScale) + (svgEdge.maxY - boardBounds.max_y * effScale)),
                };
            }
        }

        return {
            scale,
            offsetX: vb.minX + vb.width * 0.5 - bCx * scale,
            offsetY: vb.minY + vb.height * 0.5 - bCy * scale,
        };
    }

    let scale = 1.0;
    let offsetX = 0;
    let offsetY = 0;
    const matched: Array<{ fp: PcbFootprintMeta; label: RefLabelBox }> = [];
    for (const fp of fps) {
        const labels = refLabels.get(fp.reference.toUpperCase());
        if (labels && labels.length > 0) matched.push({ fp, label: labels[0]! });
    }

    if (matched.length >= 2) {
        let bestDist = 0;
        for (let i = 0; i < matched.length; i++) {
            for (let j = i + 1; j < matched.length; j++) {
                const a = matched[i]!;
                const b = matched[j]!;
                const dfp = Math.hypot(b.fp.x - a.fp.x, b.fp.y - a.fp.y);
                const dsvg = Math.hypot(b.label.x - a.label.x, b.label.y - a.label.y);
                if (dfp > bestDist && dfp > 2.0 && dsvg > 1e-3) {
                    bestDist = dfp;
                    scale = dsvg / dfp;
                }
            }
        }
        let sx = 0;
        let sy = 0;
        for (const m of matched) {
            sx += m.label.x - m.fp.x * scale;
            sy += m.label.y - m.fp.y * scale;
        }
        offsetX = sx / matched.length;
        offsetY = sy / matched.length;
    } else if (fps.length > 0) {
        let minX = Infinity;
        let maxX = -Infinity;
        for (const fp of fps) {
            minX = Math.min(minX, fp.x - fp.width * 0.5);
            maxX = Math.max(maxX, fp.x + fp.width * 0.5);
        }
        const fpSpan = Math.max(maxX - minX, 1);
        const ratio = vb.width / fpSpan;
        scale = ratio > 0.5 && ratio < 2.0 ? 1.0 : ratio;
    }

    return { scale, offsetX, offsetY };
}

export function resolvePcbComponentBox(
    fp: PcbFootprintMeta,
    fallbackValue: string,
    vb: SvgViewBox,
    tr: BoardToSvgTransform
): ResolvedPcbComponentBox {
    const { scale, offsetX, offsetY } = tr;
    const toSvgX = (mmX: number) => mmX * scale + offsetX;
    const toSvgY = (mmY: number) => mmY * scale + offsetY;

    const frot = fp.rotation ?? 0;
    const pads: ResolvedPcbPad[] = (fp.pads || []).map((p) => {
        const sw = p.w * scale;
        const sh = p.h * scale;
        return {
            number: p.number,
            kind: p.kind,
            shape: p.shape,
            x: toSvgX(p.x),
            y: toSvgY(p.y),
            w: sw,
            h: sh,
            width: sw,
            height: sh,
            angle: p.angle,
            roundrectRatio: p.roundrect_ratio,
            drill: p.drill * scale,
            layers: p.layers,
        };
    });

    const outlines: ResolvedPcbOutline[] = (fp.outlines || []).map((o) => {
        const tier = classifyOutlineTier(o.layer);
        if (o.kind === 'line') {
            return { kind: 'line', x1: toSvgX(o.x1), y1: toSvgY(o.y1), x2: toSvgX(o.x2), y2: toSvgY(o.y2), tier };
        }
        if (o.kind === 'circle') {
            return { kind: 'circle', cx: toSvgX(o.cx), cy: toSvgY(o.cy), r: o.r * scale, tier };
        }
        if (o.kind === 'arc') {
            return {
                kind: 'arc',
                x1: toSvgX(o.x1),
                y1: toSvgY(o.y1),
                mx: toSvgX(o.mx),
                my: toSvgY(o.my),
                x2: toSvgX(o.x2),
                y2: toSvgY(o.y2),
                tier,
            };
        }
        return {
            kind: 'poly',
            pts: o.pts.map(([px, py]) => [toSvgX(px), toSvgY(py)] as [number, number]),
            tier,
        };
    });

    // Compute component border in footprint-local rotated frame: enclose both the 3D physical body
    // AND all connecting pads cleanly outside the pads (never slicing across SMD pads).
    let bodyBox: ResolvedPcbBodyBox | undefined;
    const fabOutlines = outlines.filter((o) => o.tier === 'fab');
    const fabCircles = fabOutlines.filter((o): o is Extract<ResolvedPcbOutline, { kind: 'circle' }> => o.kind === 'circle');
    const allCircles = outlines.filter((o): o is Extract<ResolvedPcbOutline, { kind: 'circle' }> => o.kind === 'circle');
    const isPurelyCircular = (fabCircles.length > 0 && fabCircles.length === fabOutlines.length)
        || (fabOutlines.length === 0 && allCircles.length > 0 && allCircles.length === outlines.length && pads.every((p) => p.shape === 'circle'));

    if (isPurelyCircular) {
        const pool = fabCircles.length > 0 ? fabCircles : allCircles;
        let largest = pool[0]!;
        for (const c of pool) {
            if (c.r > largest.r) largest = c;
        }
        bodyBox = {
            cx: largest.cx,
            cy: largest.cy,
            width: largest.r * 2,
            height: largest.r * 2,
            angle: 0,
            shape: 'circle',
            radius: largest.r,
        };
    } else {
        const rad = (frot * Math.PI) / 180;
        const cosR = Math.cos(rad);
        const sinR = Math.sin(rad);
        const fpSvgX = toSvgX(fp.x);
        const fpSvgY = toSvgY(fp.y);
        // Project SVG point into footprint-local frame (matching kicad_local_to_board inverse)
        let locMinX = Infinity, locMaxX = -Infinity, locMinY = Infinity, locMaxY = -Infinity;
        const expLocal = (lx: number, ly: number) => {
            locMinX = Math.min(locMinX, lx); locMaxX = Math.max(locMaxX, lx);
            locMinY = Math.min(locMinY, ly); locMaxY = Math.max(locMaxY, ly);
        };
        const svgToLocal = (sx: number, sy: number): [number, number] => {
            const dx = sx - fpSvgX;
            const dy = sy - fpSvgY;
            return [dx * cosR - dy * sinR, dx * sinR + dy * cosR];
        };

        // 1. Include 3D physical body dimensions if present
        if (fp.body_width && fp.body_width > 0.1 && fp.body_height && fp.body_height > 0.1) {
            const ox = (fp.body_offset_x ?? 0) * scale;
            const oy = (fp.body_offset_y ?? 0) * scale;
            const bw = fp.body_width * scale;
            const bh = fp.body_height * scale;
            expLocal(ox - bw * 0.5, oy - bh * 0.5);
            expLocal(ox + bw * 0.5, oy + bh * 0.5);
        } else {
            for (const o of fabOutlines) {
                const pts: Array<[number, number]> = o.kind === 'line'
                    ? [[o.x1, o.y1], [o.x2, o.y2]]
                    : o.kind === 'circle'
                    ? [[o.cx - o.r, o.cy - o.r], [o.cx + o.r, o.cy + o.r]]
                    : o.kind === 'arc'
                    ? [[o.x1, o.y1], [o.mx, o.my], [o.x2, o.y2]]
                    : o.pts;
                for (const [px, py] of pts) {
                    const [lx, ly] = svgToLocal(px, py);
                    expLocal(lx, ly);
                }
            }
        }

        // 2. Ensure outer border always sits cleanly OUTSIDE every connecting pad
        const padClearance = 0.18 * scale;
        for (const p of pads) {
            if (!isConnectingPad(p)) continue;
            const [lcx, lcy] = svgToLocal(p.x, p.y);
            const pw = p.w ?? p.width ?? 0;
            const ph = p.h ?? p.height ?? 0;
            const relRad = ((p.angle - frot) * Math.PI) / 180;
            const lhw = Math.abs(Math.cos(relRad)) * (pw * 0.5) + Math.abs(Math.sin(relRad)) * (ph * 0.5) + padClearance;
            const lhh = Math.abs(Math.sin(relRad)) * (pw * 0.5) + Math.abs(Math.cos(relRad)) * (ph * 0.5) + padClearance;
            expLocal(lcx - lhw, lcy - lhh);
            expLocal(lcx + lhw, lcy + lhh);
        }

        if (Number.isFinite(locMinX) && locMaxX > locMinX && locMaxY > locMinY) {
            const lcx = (locMinX + locMaxX) * 0.5;
            const lcy = (locMinY + locMaxY) * 0.5;
            bodyBox = {
                cx: fpSvgX + lcx * cosR + lcy * sinR,
                cy: fpSvgY - lcx * sinR + lcy * cosR,
                width: locMaxX - locMinX,
                height: locMaxY - locMinY,
                angle: frot,
                shape: 'rect',
            };
        }
    }

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    const addPt = (x: number, y: number) => {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
    };

    for (const p of pads) {
        if (!isConnectingPad(p)) continue;
        const pw = p.w ?? p.width ?? 0;
        const ph = p.h ?? p.height ?? 0;
        const prad = (-p.angle * Math.PI) / 180;
        const phw = Math.abs(Math.cos(prad)) * (pw * 0.5) + Math.abs(Math.sin(prad)) * (ph * 0.5);
        const phh = Math.abs(Math.sin(prad)) * (pw * 0.5) + Math.abs(Math.cos(prad)) * (ph * 0.5);
        addPt(p.x - phw, p.y - phh);
        addPt(p.x + phw, p.y + phh);
    }
    if (bodyBox) {
        if (bodyBox.shape === 'circle') {
            const r = bodyBox.radius ?? bodyBox.width * 0.5;
            addPt(bodyBox.cx - r, bodyBox.cy - r);
            addPt(bodyBox.cx + r, bodyBox.cy + r);
        } else {
            const brad = (-bodyBox.angle * Math.PI) / 180;
            const bhw = bodyBox.width * 0.5;
            const bhh = bodyBox.height * 0.5;
            const extX = Math.abs(Math.cos(brad)) * bhw + Math.abs(Math.sin(brad)) * bhh;
            const extY = Math.abs(Math.sin(brad)) * bhw + Math.abs(Math.cos(brad)) * bhh;
            addPt(bodyBox.cx - extX, bodyBox.cy - extY);
            addPt(bodyBox.cx + extX, bodyBox.cy + extY);
        }
    }
    // Include fab outlines cleanly, and fall back to silk/crtyd only if neither pads nor bodyBox yielded bounds
    for (const o of outlines) {
        if (o.tier !== 'fab' && (bodyBox || pads.length > 0)) continue;
        if (o.kind === 'line') {
            addPt(o.x1, o.y1);
            addPt(o.x2, o.y2);
        } else if (o.kind === 'circle') {
            addPt(o.cx - o.r, o.cy - o.r);
            addPt(o.cx + o.r, o.cy + o.r);
        } else if (o.kind === 'arc') {
            addPt(o.x1, o.y1);
            addPt(o.mx, o.my);
            addPt(o.x2, o.y2);
        } else {
            for (const [px, py] of o.pts) addPt(px, py);
        }
    }

    const cx = Number.isFinite(minX) ? (minX + maxX) * 0.5 : toSvgX(fp.x);
    const cy = Number.isFinite(minY) ? (minY + maxY) * 0.5 : toSvgY(fp.y);
    const width = Number.isFinite(minX) ? Math.max(maxX - minX, vb.width * 0.015) : Math.max(fp.width * scale, vb.width * 0.022);
    const height = Number.isFinite(minY) ? Math.max(maxY - minY, vb.height * 0.015) : Math.max(fp.height * scale, vb.height * 0.022);

    return {
        reference: fp.reference,
        value: fp.value || fallbackValue,
        side: fp.side === 'bottom' ? 'bottom' : 'top',
        cx,
        cy,
        width,
        height,
        rotation: frot,
        bodyBox,
        pads,
        outlines,
    };
}

function traceArcFromThreePoints(
    ctx: CanvasRenderingContext2D,
    x1: number,
    y1: number,
    mx: number,
    my: number,
    x2: number,
    y2: number
) {
    const d = 2 * (x1 * (my - y2) + mx * (y2 - y1) + x2 * (y1 - my));
    if (Math.abs(d) < 1e-6) {
        ctx.moveTo(x1, y1);
        ctx.lineTo(mx, my);
        ctx.lineTo(x2, y2);
        return;
    }
    const aSq = x1 * x1 + y1 * y1;
    const bSq = mx * mx + my * my;
    const cSq = x2 * x2 + y2 * y2;
    const cx = (aSq * (my - y2) + bSq * (y2 - y1) + cSq * (y1 - my)) / d;
    const cy = (aSq * (x2 - mx) + bSq * (x1 - x2) + cSq * (mx - x1)) / d;
    const r = Math.hypot(x1 - cx, y1 - cy);

    const ang1 = Math.atan2(y1 - cy, x1 - cx);
    const angM = Math.atan2(my - cy, mx - cx);
    const ang2 = Math.atan2(y2 - cy, x2 - cx);

    const norm = (a: number) => ((a % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    const sweepCw = norm(ang2 - ang1);
    const midCw = norm(angM - ang1);
    const anticlockwise = midCw > sweepCw;
    ctx.arc(cx, cy, r, ang1, ang2, anticlockwise);
}

function tracePadPath(ctx: CanvasRenderingContext2D, pad: ResolvedPcbPad) {
    const pw = pad.w ?? pad.width ?? 0;
    const ph = pad.h ?? pad.height ?? 0;
    const hw = pw * 0.5;
    const hh = ph * 0.5;
    ctx.beginPath();
    if (pad.shape === 'circle') {
        ctx.arc(0, 0, Math.max(hw, hh), 0, Math.PI * 2);
    } else if (pad.shape === 'oval') {
        ctx.roundRect(-hw, -hh, pw, ph, Math.min(hw, hh));
    } else if (pad.shape === 'roundrect') {
        const r = Math.min(pw, ph) * Math.min(0.5, Math.max(0.05, pad.roundrectRatio || 0.25));
        ctx.roundRect(-hw, -hh, pw, ph, r);
    } else {
        const r = Math.min(hw, hh) * 0.08;
        ctx.roundRect(-hw, -hh, pw, ph, r);
    }
}

export function drawHighlightedComponentGeometry(
    ctx: CanvasRenderingContext2D,
    compBox: ResolvedPcbComponentBox,
    scale: number,
    options?: {
        mainColor?: string;
        padFill?: string;
        padStroke?: string;
        glowColor?: string;
        lineScaleBoost?: number;
    }
) {
    const isBottom = compBox.side === 'bottom';
    const mainColor = options?.mainColor ?? (isBottom ? '#FBBF24' : '#22D3EE');
    const padFill = options?.padFill ?? (isBottom ? 'rgba(251, 191, 36, 0.16)' : 'rgba(34, 211, 238, 0.16)');
    const bodyFill = isBottom ? 'rgba(251, 191, 36, 0.05)' : 'rgba(34, 211, 238, 0.05)';
    const padStroke = options?.padStroke ?? (isBottom ? '#FDE68A' : '#67E8F9');
    const glowColor = options?.glowColor ?? (isBottom ? 'rgba(251, 191, 36, 0.65)' : 'rgba(34, 211, 238, 0.65)');
    const boost = options?.lineScaleBoost ?? 1;
    const pxUnit = 1 / Math.max(scale, 1e-4);

    // Stage 1: Highlight connecting copper/drill pads first while keeping real copper colors vivid underneath
    if (compBox.pads.length > 0) {
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        const padStrokeW = Math.max(1.35 * pxUnit * boost, 0.032);

        for (const pad of compBox.pads) {
            if (!isConnectingPad(pad)) continue;
            ctx.save();
            ctx.translate(pad.x, pad.y);
            if (pad.angle !== 0) {
                ctx.rotate((-pad.angle * Math.PI) / 180);
            }

            if (pad.kind === 'np_thru_hole' && pad.drill > 0) {
                ctx.beginPath();
                ctx.arc(0, 0, pad.drill * 0.5, 0, Math.PI * 2);
                ctx.strokeStyle = padStroke;
                ctx.lineWidth = Math.max(1.1 * pxUnit * boost, 0.028);
                ctx.setLineDash([3 * pxUnit, 2.5 * pxUnit]);
                ctx.stroke();
                ctx.restore();
                continue;
            }

            tracePadPath(ctx, pad);
            ctx.fillStyle = padFill;
            ctx.fill();
            ctx.shadowColor = glowColor;
            ctx.shadowBlur = 6;
            ctx.strokeStyle = padStroke;
            ctx.lineWidth = padStrokeW;
            ctx.stroke();

            if (pad.drill > 0) {
                ctx.shadowBlur = 0;
                ctx.beginPath();
                ctx.arc(0, 0, pad.drill * 0.5, 0, Math.PI * 2);
                ctx.strokeStyle = 'rgba(248, 250, 252, 0.9)';
                ctx.lineWidth = Math.max(0.9 * pxUnit, 0.022);
                ctx.stroke();
            }
            ctx.restore();
        }
        ctx.restore();
    }

    // Stage 2: Highlight the real physical component body border (exact 3D View dimensions + rotation)
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const borderW = Math.max(1.9 * boost * pxUnit, 0.048);

    if (compBox.bodyBox) {
        const b = compBox.bodyBox;
        ctx.translate(b.cx, b.cy);
        if (b.angle !== 0) {
            ctx.rotate((-b.angle * Math.PI) / 180);
        }
        ctx.beginPath();
        if (b.shape === 'circle') {
            const r = Math.max(0.1, b.radius ?? b.width * 0.5);
            ctx.arc(0, 0, r, 0, Math.PI * 2);
        } else {
            const r = Math.min(Math.min(b.width, b.height) * 0.04, 0.18);
            ctx.roundRect(-b.width * 0.5, -b.height * 0.5, b.width, b.height, r);
        }
        ctx.fillStyle = bodyFill;
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.strokeStyle = 'rgba(8, 12, 20, 0.62)';
        ctx.lineWidth = borderW + 1.4 * pxUnit;
        ctx.stroke();
        ctx.shadowColor = glowColor;
        ctx.shadowBlur = 9;
        ctx.strokeStyle = mainColor;
        ctx.lineWidth = borderW;
        ctx.stroke();
    } else {
        const fabOrSilk = compBox.outlines.filter((o) => o.tier === 'fab' || o.tier === 'silk');
        const prims = fabOrSilk.length > 0 ? fabOrSilk : compBox.outlines;
        if (prims.length > 0) {
            ctx.strokeStyle = mainColor;
            ctx.globalAlpha = 0.94;
            ctx.shadowColor = glowColor;
            ctx.shadowBlur = 9;
            ctx.lineWidth = borderW;
            for (const o of prims) {
                ctx.beginPath();
                if (o.kind === 'line') {
                    ctx.moveTo(o.x1, o.y1);
                    ctx.lineTo(o.x2, o.y2);
                } else if (o.kind === 'circle') {
                    ctx.arc(o.cx, o.cy, Math.max(0.1, o.r), 0, Math.PI * 2);
                } else if (o.kind === 'arc') {
                    traceArcFromThreePoints(ctx, o.x1, o.y1, o.mx, o.my, o.x2, o.y2);
                } else if (o.kind === 'poly' && o.pts.length >= 2) {
                    ctx.moveTo(o.pts[0]![0], o.pts[0]![1]);
                    for (let k = 1; k < o.pts.length; k++) ctx.lineTo(o.pts[k]![0], o.pts[k]![1]);
                    ctx.closePath();
                }
                ctx.stroke();
            }
        } else {
            ctx.strokeStyle = mainColor;
            ctx.shadowColor = glowColor;
            ctx.shadowBlur = 9;
            ctx.lineWidth = borderW;
            ctx.beginPath();
            ctx.roundRect(
                compBox.cx - compBox.width * 0.5,
                compBox.cy - compBox.height * 0.5,
                compBox.width,
                compBox.height,
                Math.min(Math.min(compBox.width, compBox.height) * 0.08, 0.25)
            );
            ctx.stroke();
        }
    }
    ctx.restore();
}

/**
 * Accurately finds the best matching PCB component at a given SVG coordinate.
 * Prioritizes exact soldering pad hits, footprint proximity, and visible board side.
 */
export function findBestPcbComponentAtPoint(
    point: { x: number; y: number },
    components: Iterable<ResolvedPcbComponentBox>,
    preferredSide?: 'top' | 'bottom' | null
): ResolvedPcbComponentBox | null {
    let bestHit: ResolvedPcbComponentBox | null = null;
    let bestScore = Infinity;

    for (const comp of components) {
        const sideMatches = !preferredSide || comp.side === preferredSide;

        // 1. Check exact soldering pad hits first (highest accuracy)
        if (comp.pads && comp.pads.length > 0) {
            let hitPad = false;
            for (const pad of comp.pads) {
                if (!isConnectingPad(pad)) continue;
                const dx = point.x - pad.x;
                const dy = point.y - pad.y;
                const prad = (pad.angle * Math.PI) / 180;
                const cosP = Math.cos(prad);
                const sinP = Math.sin(prad);
                // Transform world delta into pad-local coordinates
                const localX = Math.abs(dx * cosP - dy * sinP);
                const localY = Math.abs(dx * sinP + dy * cosP);
                const padW = Number.isFinite(pad.w) ? (pad.w as number) : (pad.width ?? 0);
                const padH = Number.isFinite(pad.h) ? (pad.h as number) : (pad.height ?? 0);
                const padRadiusX = Math.max(padW * 0.6, 0.3);
                const padRadiusY = Math.max(padH * 0.6, 0.3);
                if (localX <= padRadiusX && localY <= padRadiusY) {
                    hitPad = true;
                    break;
                }
            }
            if (hitPad) {
                const distToCenter = Math.hypot(point.x - comp.cx, point.y - comp.cy);
                const score = distToCenter * (sideMatches ? 0.2 : 2.5);
                if (score < bestScore) {
                    bestScore = score;
                    bestHit = comp;
                    continue;
                }
            }
        }

        // 2. Check footprint boundary / courtyard / silkscreen extent
        const halfW = Math.max(comp.width * 0.55, 0.5);
        const halfH = Math.max(comp.height * 0.55, 0.5);
        const dx = Math.abs(point.x - comp.cx);
        const dy = Math.abs(point.y - comp.cy);

        if (dx <= halfW && dy <= halfH) {
            const area = comp.width * comp.height;
            const distNorm = (dx / halfW) + (dy / halfH);
            const score = (distNorm * 12 + area) * (sideMatches ? 1.0 : 8.0);
            if (score < bestScore) {
                bestScore = score;
                bestHit = comp;
            }
        }
    }

    return bestHit;
}

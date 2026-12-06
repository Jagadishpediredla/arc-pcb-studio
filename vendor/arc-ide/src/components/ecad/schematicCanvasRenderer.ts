import type { EcadNetlistData } from '../../stores/ecad/ecadTypes';
import {
    distanceToSegment,
    netNamesMatch,
    normalizeNetName,
    type KicadSheetGraphResult,
    type SchematicSymbolPrimitives,
    type SchematicWireCluster,
    type SchPinPoint,
    type SchLabelAnchor,
} from './ecadSchTypes';
import {
    scheduleSchematicCrispCrop,
    type CrispCropLayer,
    type SvgCanvasAsset,
    type SvgViewBox,
} from './svgCanvasUtils';
export { scheduleSchematicCrispCrop, type CrispCropLayer };
import type { CanvasViewportState } from './useCanvasViewport';
import { KICAD_SCHEMATIC_GRID_MM } from './schCadTypes';
import type { SchematicRevealTimeline } from '../../stores/ecad/ecadChoreographyStore';
import { renderLiveSchVectorSheet } from './schGalPainter';


export interface ResolvedSchematicSymbol {
    reference: string;
    value: string;
    sheetIndex: number;
    cx: number;
    cy: number;
    width: number;
    height: number;
    isPower?: boolean;
}

export interface HoveredSchematicItem {
    type: 'component' | 'wire' | 'label';
    title: string;
    x: number;
    y: number;
    sym?: ResolvedSchematicSymbol;
    cluster?: SchematicWireCluster;
    label?: SchLabelAnchor;
}

export type SchHitResult =
    | { type: 'wire'; cluster: SchematicWireCluster }
    | { type: 'component'; sym: ResolvedSchematicSymbol }
    | { type: 'label'; label: SchLabelAnchor }
    | null;

function applyVectorTransform(
    ctx: CanvasRenderingContext2D,
    tr: { deg: number; cx: number; cy: number } | null
) {
    if (!tr) return;
    ctx.translate(tr.cx, tr.cy);
    ctx.rotate((tr.deg * Math.PI) / 180);
    ctx.translate(-tr.cx, -tr.cy);
}

export interface LabelBounds {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    anchorX: number;
    anchorY: number;
}

/**
 * Calculates accurate world-space bounding box for KiCad schematic net labels
 * honoring both orientation `angle` AND `(justify left|right|center)` plus font size.
 */
export function getLabelBounds(lb: SchLabelAnchor): LabelBounds {
    if (
        lb.primitives &&
        Number.isFinite(lb.primitives.minX) &&
        Number.isFinite(lb.primitives.maxX) &&
        Number.isFinite(lb.primitives.minY) &&
        Number.isFinite(lb.primitives.maxY)
    ) {
        return {
            minX: lb.primitives.minX,
            maxX: lb.primitives.maxX,
            minY: lb.primitives.minY,
            maxY: lb.primitives.maxY,
            anchorX: lb.x,
            anchorY: lb.y,
        };
    }

    const angle = (((lb.angle || 0) % 360) + 360) % 360;
    const fs = lb.fontSize && lb.fontSize > 0 ? lb.fontSize : 1.27;
    const len = Math.max(1, lb.name.length);
    const isGlobalOrHier = lb.kind === 'global_label' || lb.kind === 'hierarchical_label' || lb.kind === 'sheet_pin';
    const textW = len * fs * 0.94;
    const boxW = isGlobalOrHier ? Math.max(fs * 2.4, textW + fs * 0.78) : Math.max(fs * 1.4, textW + fs * 0.25);
    const boxH = isGlobalOrHier ? fs * 2.0 : fs * 1.25;

    let minX: number;
    let maxX: number;
    let minY: number;
    let maxY: number;

    const isVertical = Math.abs(angle - 90) < 30 || Math.abs(angle - 270) < 30;
    if (!isVertical) {
        const extendsLeft =
            lb.justify === 'right' || (!lb.justify && Math.abs(angle - 180) < 30);
        if (lb.justify === 'center') {
            minX = lb.x - boxW / 2;
            maxX = lb.x + boxW / 2;
        } else if (extendsLeft) {
            minX = lb.x - boxW;
            maxX = lb.x;
        } else {
            minX = lb.x;
            maxX = lb.x + boxW;
        }
        if (isGlobalOrHier) {
            minY = lb.y - boxH / 2;
            maxY = lb.y + boxH / 2;
        } else {
            minY = lb.y - boxH;
            maxY = lb.y + 0.15;
        }
    } else {
        const extendsDown =
            lb.justify === 'right' || (!lb.justify && Math.abs(angle - 270) < 30);
        if (lb.justify === 'center') {
            minY = lb.y - boxW / 2;
            maxY = lb.y + boxW / 2;
        } else if (extendsDown) {
            minY = lb.y;
            maxY = lb.y + boxW;
        } else {
            minY = lb.y - boxW;
            maxY = lb.y;
        }
        if (isGlobalOrHier) {
            minX = lb.x - boxH / 2;
            maxX = lb.x + boxH / 2;
        } else {
            minX = lb.x - boxH;
            maxX = lb.x + 0.15;
        }
    }

    return { minX, maxX, minY, maxY, anchorX: lb.x, anchorY: lb.y };
}

/**
 * Draws exact vector contour and stroked-text glyph highlights on a schematic label
 * using the same world-space SVG primitive technique as `drawSymbolHalo` (zero dummy bounding boxes).
 */
export function drawLabelHalo(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    vp: CanvasViewportState,
    lb: SchLabelAnchor,
    color = '#2563EB',
    _fillAlpha = 0
): void {
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.scale(vp.scale, vp.scale);
    ctx.translate(-vp.cx, -vp.cy);
    ctx.shadowBlur = 0;
    ctx.shadowColor = 'transparent';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = color;

    const prims = lb.primitives;
    if (
        prims &&
        (prims.paths.length > 0 || prims.rects.length > 0 || prims.lines.length > 0 || prims.textPaths.length > 0)
    ) {
        ctx.lineWidth = Math.max(0.26, 2.15 / Math.max(vp.scale, 1e-3));
        for (const r of prims.rects) {
            ctx.save();
            applyVectorTransform(ctx, r.transform);
            ctx.strokeRect(r.x, r.y, r.w, r.h);
            ctx.restore();
        }
        for (const l of prims.lines) {
            ctx.save();
            applyVectorTransform(ctx, l.transform);
            ctx.beginPath();
            ctx.moveTo(l.x1, l.y1);
            ctx.lineTo(l.x2, l.y2);
            ctx.stroke();
            ctx.restore();
        }
        for (const p of prims.paths) {
            ctx.save();
            applyVectorTransform(ctx, p.transform);
            const path2d = new Path2D(p.d);
            ctx.stroke(path2d);
            ctx.restore();
        }
        if (prims.textPaths.length > 0) {
            ctx.lineWidth = Math.max(0.20, 1.65 / Math.max(vp.scale, 1e-3));
            for (const tp of prims.textPaths) {
                ctx.save();
                applyVectorTransform(ctx, tp.transform);
                const path2d = new Path2D(tp.d);
                ctx.stroke(path2d);
                ctx.restore();
            }
        } else if (prims.rects.length > 0) {
            const r = prims.rects[0];
            ctx.save();
            applyVectorTransform(ctx, r.transform);
            ctx.fillStyle = color;
            ctx.font = '500 1.38px monospace';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(lb.name, r.x + r.w * 0.5, r.y + r.h * 0.5);
            ctx.restore();
        }
        ctx.restore();
        return;
    }

    // Fallback when live-edited label is awaiting background SVG re-export
    const b = getLabelBounds(lb);
    const isGlobalOrHier = lb.kind === 'global_label' || lb.kind === 'hierarchical_label' || lb.kind === 'sheet_pin';
    if (isGlobalOrHier) {
        ctx.lineWidth = Math.max(0.26, 2.15 / Math.max(vp.scale, 1e-3));
        ctx.strokeRect(b.minX, b.minY, b.maxX - b.minX, b.maxY - b.minY);
    }
    const fs = lb.fontSize && lb.fontSize > 0 ? lb.fontSize * 1.08 : 1.38;
    const cx = (b.minX + b.maxX) / 2;
    const cy = (b.minY + b.maxY) / 2;
    const angle = (((lb.angle || 0) % 360) + 360) % 360;
    const isVert = Math.abs(angle - 90) < 30 || Math.abs(angle - 270) < 30;
    ctx.translate(cx, cy);
    if (isVert) ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = color;
    ctx.font = `500 ${fs}px monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(lb.name, 0, 0);
    ctx.restore();
}

/**
 * Draws clean KiCad contour highlight on symbol edges (outer rectangles, circles,
 * lines/pins, paths/arcs, and power-symbol value glyph strokes) without filling interiors.
 */
export function drawSymbolHalo(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    vp: CanvasViewportState,
    prims: SchematicSymbolPrimitives,
    haloColor = '#64B5F6',
    _coreColor?: string
): void {
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.scale(vp.scale, vp.scale);
    ctx.translate(-vp.cx, -vp.cy);
    ctx.shadowBlur = 0;
    ctx.shadowColor = 'transparent';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    ctx.strokeStyle = haloColor;
    ctx.lineWidth = Math.max(0.28, 2.2 / Math.max(vp.scale, 1e-3));

    for (const r of prims.rects) {
        ctx.save();
        applyVectorTransform(ctx, r.transform);
        ctx.strokeRect(r.x, r.y, r.w, r.h);
        ctx.restore();
    }

    for (const c of prims.circles) {
        ctx.save();
        applyVectorTransform(ctx, c.transform);
        ctx.beginPath();
        ctx.arc(c.cx, c.cy, c.r, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
    }

    for (const l of prims.lines) {
        ctx.save();
        applyVectorTransform(ctx, l.transform);
        ctx.beginPath();
        ctx.moveTo(l.x1, l.y1);
        ctx.lineTo(l.x2, l.y2);
        ctx.stroke();
        ctx.restore();
    }

    for (const p of prims.paths) {
        ctx.save();
        applyVectorTransform(ctx, p.transform);
        const path2d = new Path2D(p.d);
        ctx.stroke(path2d);
        ctx.restore();
    }

    if (
        prims.textPaths &&
        prims.textPaths.length > 0 &&
        (prims.isPower ||
            (prims.rects.length === 0 &&
                prims.circles.length === 0 &&
                prims.lines.length === 0 &&
                prims.paths.length === 0))
    ) {
        ctx.lineWidth = Math.max(0.20, 1.65 / Math.max(vp.scale, 1e-3));
        for (const tp of prims.textPaths) {
            ctx.save();
            applyVectorTransform(ctx, tp.transform);
            const path2d = new Path2D(tp.d);
            ctx.stroke(path2d);
            ctx.restore();
        }
    }

    ctx.restore();
}

/**
 * Highlights all wire segments and connected pin terminals of a net end-to-end.
 */
export function drawNetHighlight(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    vp: CanvasViewportState,
    clusters: SchematicWireCluster[],
    pinPoints: SchPinPoint[] | undefined,
    color = '#2563EB',
    lineWidthPx = 2.6,
    glow = false
): void {
    if (clusters.length === 0 && (!pinPoints || pinPoints.length === 0)) return;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidthPx;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (glow) {
        ctx.shadowColor = 'rgba(56, 189, 248, 0.5)';
        ctx.shadowBlur = 5;
    } else {
        ctx.shadowBlur = 0;
    }

    if (clusters.length > 0) {
        ctx.beginPath();
        for (const cl of clusters) {
            for (const seg of cl.segments) {
                const sx1 = w / 2 + (seg.x1 - vp.cx) * vp.scale;
                const sy1 = h / 2 + (seg.y1 - vp.cy) * vp.scale;
                const sx2 = w / 2 + (seg.x2 - vp.cx) * vp.scale;
                const sy2 = h / 2 + (seg.y2 - vp.cy) * vp.scale;
                ctx.moveTo(sx1, sy1);
                ctx.lineTo(sx2, sy2);
            }
        }
        ctx.stroke();
    }

    if (pinPoints && pinPoints.length > 0) {
        const ringRadPx = Math.max(2.6, Math.min(6.5, 0.38 * vp.scale));
        ctx.shadowBlur = 0;
        ctx.fillStyle = '#FFFFFF';
        ctx.lineWidth = 1.6;
        for (const pt of pinPoints) {
            const px = w / 2 + (pt.x - vp.cx) * vp.scale;
            const py = h / 2 + (pt.y - vp.cy) * vp.scale;
            ctx.beginPath();
            ctx.arc(px, py, ringRadPx, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
        }
    }
    ctx.restore();
}

export function getClustersForNet(
    clusters: SchematicWireCluster[],
    targetNet: string,
    fallbackCluster?: SchematicWireCluster
): SchematicWireCluster[] {
    const matched = clusters.filter(
        (c) => netNamesMatch(c.netName, targetNet) || `Net-${c.id}` === targetNet
    );
    if (matched.length > 0) return matched;
    return fallbackCluster ? [fallbackCluster] : [];
}

/**
 * Deterministic unified schematic hit-tester shared by both hover and click.
 * Uses tight `< 0.95 mm` wire tolerance (< half of KiCad 2.54 mm pin pitch)
 * so adjacent parallel nets never cross-contaminate, and exact primitive bounds
 * for components preferring smallest body area on nested overlaps.
 */
export function findSchematicHitTarget(
    svgX: number,
    svgY: number,
    scale: number,
    clusters: SchematicWireCluster[],
    primitivesMap: Map<string, SchematicSymbolPrimitives[]>,
    symbolsMap: Map<string, ResolvedSchematicSymbol[]>,
    labels?: SchLabelAnchor[]
): SchHitResult {
    // 0. Check net labels first when directly targeted
    if (labels && labels.length > 0) {
        const pad = Math.min(1.2, Math.max(0.6, 5 / Math.max(scale, 0.1)));
        for (const lb of labels) {
            const b = getLabelBounds(lb);
            if (
                svgX >= b.minX - pad &&
                svgX <= b.maxX + pad &&
                svgY >= b.minY - pad &&
                svgY <= b.maxY + pad
            ) {
                return { type: 'label', label: lb };
            }
        }
    }

    // 1. Check wires first with strict sub-grid tolerance (<= 0.95 mm)
    const wireTolerance = Math.min(0.95, Math.max(0.42, 6 / Math.max(scale, 0.1)));
    let bestCluster: SchematicWireCluster | null = null;
    let bestWireDist = Infinity;

    for (const cluster of clusters) {
        if (
            svgX < cluster.minX - wireTolerance ||
            svgX > cluster.maxX + wireTolerance ||
            svgY < cluster.minY - wireTolerance ||
            svgY > cluster.maxY + wireTolerance
        ) {
            continue;
        }
        for (const seg of cluster.segments) {
            const d = distanceToSegment(svgX, svgY, seg.x1, seg.y1, seg.x2, seg.y2);
            if (d <= wireTolerance && d < bestWireDist) {
                bestWireDist = d;
                bestCluster = cluster;
            }
        }
    }

    if (bestCluster) {
        return { type: 'wire', cluster: bestCluster };
    }

    // 2. Check exact component primitive bounds (includes power symbols: +5V, VCC, GND, PWR_FLAG!)
    const primPad = Math.min(0.85, Math.max(0.35, 5 / Math.max(scale, 0.1)));
    let bestComp: ResolvedSchematicSymbol | null = null;
    let bestArea = Infinity;
    let bestDist = Infinity;

    for (const [upper, primList] of primitivesMap.entries()) {
        const syms = symbolsMap.get(upper);
        for (const prim of primList) {
            if (
                svgX >= prim.minX - primPad &&
                svgX <= prim.maxX + primPad &&
                svgY >= prim.minY - primPad &&
                svgY <= prim.maxY + primPad
            ) {
                const area = prim.width * prim.height;
                const d = Math.hypot(svgX - prim.cx, svgY - prim.cy);
                if (area < bestArea - 1 || (Math.abs(area - bestArea) <= 1 && d < bestDist)) {
                    bestArea = area;
                    bestDist = d;
                    const matchedMeta = syms?.find((s) => Math.hypot(s.cx - prim.cx, s.cy - prim.cy) < 1) || syms?.[0];
                    bestComp = matchedMeta || {
                        reference: prim.reference,
                        value: prim.value || '',
                        sheetIndex: 0,
                        cx: prim.cx,
                        cy: prim.cy,
                        width: prim.width,
                        height: prim.height,
                        isPower: Boolean(prim.isPower || upper.startsWith('#')),
                    };
                }
            }
        }
    }

    if (bestComp) return { type: 'component', sym: bestComp };

    // 3. Fallback symbol label box check when vector primitives are absent
    for (const list of symbolsMap.values()) {
        for (const sym of list) {
            const isPassive = /^([CRLD]|FB|TP|#PWR|#FLG)/i.test(sym.reference);
            const halfW = Math.min(sym.width * 0.5, isPassive ? 2.5 : 7.0);
            const halfH = Math.min(sym.height * 0.5, isPassive ? 3.5 : 7.0);
            if (Math.abs(svgX - sym.cx) <= halfW && Math.abs(svgY - sym.cy) <= halfH) {
                const d = Math.hypot(svgX - sym.cx, svgY - sym.cy);
                if (d < bestDist) {
                    bestDist = d;
                    bestComp = sym;
                }
            }
        }
    }

    return bestComp ? { type: 'component', sym: bestComp } : null;
}

export function getPinPointsForNet(
    netToPinPoints: Map<string, SchPinPoint[]>,
    netName: string
): SchPinPoint[] {
    return netToPinPoints.get(normalizeNetName(netName)) || [];
}

export interface SchematicCanvasFrameParams {
    ctx: CanvasRenderingContext2D;
    w: number;
    h: number;
    vp: CanvasViewportState;
    dpr?: number;
    moving?: boolean;
    asset: SvgCanvasAsset;
    clipViewBox: SvgViewBox | null;
    crisp: CrispCropLayer | null;
    selectedRef: string | null;
    selectedNet: string | null;
    activeNetPoint?: { x: number; y: number } | null;
    hoveredItem: HoveredSchematicItem | null;
    netlist: EcadNetlistData | null;
    primitivesMap: Map<string, SchematicSymbolPrimitives[]>;
    symbolsMap: Map<string, ResolvedSchematicSymbol[]>;
    clusters: SchematicWireCluster[];
    netPinsMap: Map<string, SchPinPoint[]>;
    labels?: SchLabelAnchor[];
    spotlight?: boolean;
    showGrid?: boolean;
    gridStepMm?: number;
    gridStyle?: 'dots' | 'lines';
    isDirtyFromSvg?: boolean;
    liveGraph?: KicadSheetGraphResult | null;
    choreographyTimeline?: SchematicRevealTimeline | null;
}

/**
 * Renders a crisp, pixel-aligned KiCad Eeschema grid (Dots or Lines with 5x major emphasis).
 * Auto-decimates when zoomed out so the canvas never turns muddy.
 */
function drawSchematicGrid(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    vp: CanvasViewportState,
    gridStepMm = KICAD_SCHEMATIC_GRID_MM,
    gridStyle: 'dots' | 'lines' = 'dots',
): void {
    let effectiveMm = Math.max(0.1, gridStepMm);
    let stepPx = effectiveMm * vp.scale;
    // In zoomed-out high view, keep larger minimum pixel spacing so dots never crowd the sheet
    const minStepPx = vp.scale < 8 ? 18 : 14;
    while (stepPx < minStepPx && effectiveMm < 101.6) {
        effectiveMm *= 2;
        stepPx = effectiveMm * vp.scale;
    }
    if (stepPx < 10) return;

    const worldLeft = vp.cx - w / (2 * vp.scale);
    const worldRight = vp.cx + w / (2 * vp.scale);
    const worldTop = vp.cy - h / (2 * vp.scale);
    const worldBottom = vp.cy + h / (2 * vp.scale);

    const startIx = Math.floor(worldLeft / effectiveMm);
    const endIx = Math.ceil(worldRight / effectiveMm);
    const startIy = Math.floor(worldTop / effectiveMm);
    const endIy = Math.ceil(worldBottom / effectiveMm);

    const cols = endIx - startIx + 1;
    const rows = endIy - startIy + 1;
    if (cols * rows > 12000) return;

    // Monotonic zoom progression: small & subtle in zoomed-out high view (zoomT -> 0),
    // clean, crisp, and clearly visible in zoomed-in inner view (zoomT -> 1).
    const zoomT = Math.max(0, Math.min(1, (vp.scale - 3.5) / 18));

    ctx.save();
    if (gridStyle === 'lines') {
        const minorLineAlpha = (0.06 + 0.12 * zoomT).toFixed(3);
        const majorLineAlpha = (0.13 + 0.21 * zoomT).toFixed(3);
        ctx.strokeStyle = `rgba(71, 85, 105, ${minorLineAlpha})`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let ix = startIx; ix <= endIx; ix++) {
            if (ix % 5 === 0) continue;
            const sx = Math.round(w / 2 + (ix * effectiveMm - vp.cx) * vp.scale) + 0.5;
            ctx.moveTo(sx, 0);
            ctx.lineTo(sx, h);
        }
        for (let iy = startIy; iy <= endIy; iy++) {
            if (iy % 5 === 0) continue;
            const sy = Math.round(h / 2 + (iy * effectiveMm - vp.cy) * vp.scale) + 0.5;
            ctx.moveTo(0, sy);
            ctx.lineTo(w, sy);
        }
        ctx.stroke();

        ctx.strokeStyle = `rgba(51, 65, 85, ${majorLineAlpha})`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let ix = startIx; ix <= endIx; ix++) {
            if (ix % 5 !== 0) continue;
            const sx = Math.round(w / 2 + (ix * effectiveMm - vp.cx) * vp.scale) + 0.5;
            ctx.moveTo(sx, 0);
            ctx.lineTo(sx, h);
        }
        for (let iy = startIy; iy <= endIy; iy++) {
            if (iy % 5 !== 0) continue;
            const sy = Math.round(h / 2 + (iy * effectiveMm - vp.cy) * vp.scale) + 0.5;
            ctx.moveTo(0, sy);
            ctx.lineTo(w, sy);
        }
        ctx.stroke();
    } else {
        const minorSize = 0.95 + 0.9 * zoomT;
        const minorOffset = minorSize * 0.5;
        const minorAlpha = (0.14 + 0.38 * zoomT).toFixed(3);
        ctx.fillStyle = `rgba(51, 65, 85, ${minorAlpha})`;
        for (let ix = startIx; ix <= endIx; ix++) {
            const sx = Math.round(w / 2 + (ix * effectiveMm - vp.cx) * vp.scale);
            const majorX = ix % 5 === 0;
            for (let iy = startIy; iy <= endIy; iy++) {
                if (majorX && iy % 5 === 0) continue;
                const sy = Math.round(h / 2 + (iy * effectiveMm - vp.cy) * vp.scale);
                ctx.fillRect(sx - minorOffset, sy - minorOffset, minorSize, minorSize);
            }
        }

        const majorSize = 1.35 + 1.25 * zoomT;
        const majorOffset = majorSize * 0.5;
        const majorAlpha = (0.22 + 0.50 * zoomT).toFixed(3);
        ctx.fillStyle = `rgba(30, 41, 59, ${majorAlpha})`;
        for (let ix = startIx; ix <= endIx; ix++) {
            if (ix % 5 !== 0) continue;
            const sx = Math.round(w / 2 + (ix * effectiveMm - vp.cx) * vp.scale);
            for (let iy = startIy; iy <= endIy; iy++) {
                if (iy % 5 !== 0) continue;
                const sy = Math.round(h / 2 + (iy * effectiveMm - vp.cy) * vp.scale);
                ctx.fillRect(sx - majorOffset, sy - majorOffset, majorSize, majorSize);
            }
        }
    }
    ctx.restore();
}

export function drawSchematicCanvasFrame({
    ctx,
    w,
    h,
    vp,
    dpr = 1,
    moving = false,
    asset,
    clipViewBox,
    crisp,
    selectedRef,
    selectedNet,
    activeNetPoint,
    hoveredItem,
    netlist,
    primitivesMap,
    symbolsMap,
    clusters,
    netPinsMap,
    labels,
    spotlight,
    showGrid,
    gridStepMm,
    gridStyle,
    isDirtyFromSvg,
    liveGraph,
}: SchematicCanvasFrameParams): void {
    const vb = asset.viewBox;
    const clipVb = clipViewBox || vb;
    const cardX = w / 2 + (clipVb.minX - vp.cx) * vp.scale;
    const cardY = h / 2 + (clipVb.minY - vp.cy) * vp.scale;
    const cardW = clipVb.width * vp.scale;
    const cardH = clipVb.height * vp.scale;

    const cardFullyCoversViewport =
        cardX <= 0 && cardY <= 0 && cardX + cardW >= w && cardY + cardH >= h;

    if (cardFullyCoversViewport) {
        ctx.fillStyle = '#F5F4EF';
        ctx.fillRect(0, 0, w, h);
    } else {
        // Lightweight multi-stop drop backdrop without expensive full-frame Gaussian shadowBlur stalls
        ctx.fillStyle = 'rgba(0, 0, 0, 0.32)';
        ctx.beginPath();
        ctx.roundRect(cardX + 2, cardY + 6, cardW, cardH, 10);
        ctx.fill();

        ctx.fillStyle = '#F5F4EF';
        ctx.beginPath();
        ctx.roundRect(cardX, cardY, cardW, cardH, 8);
        ctx.fill();
    }

    ctx.save();
    if (!cardFullyCoversViewport) {
        ctx.beginPath();
        ctx.roundRect(cardX, cardY, cardW, cardH, 8);
        ctx.clip();
    }
    if (showGrid) {
        drawSchematicGrid(ctx, w, h, vp, gridStepMm, gridStyle);
    }

    const dx = w / 2 + (vb.minX - vp.cx) * vp.scale;
    const dy = h / 2 + (vb.minY - vp.cy) * vp.scale;
    const dw = vb.width * vp.scale;
    const dh = vb.height * vp.scale;

    // When live S-expression edits/undo are ahead of background kicad-cli SVG export,
    // paint the live parsed S-expression vectors directly (<5ms) instead of the stale SVG bitmap.
    if (isDirtyFromSvg && liveGraph) {
        renderLiveSchVectorSheet(ctx, w, h, vp, liveGraph);
    } else {

    // Pick GPU-resident mipmap strictly without upscaling against physical pixels
    const backingScale = Math.max(dpr, 1);
    const physicalDw = dw * backingScale;
    const useMidMip = Boolean(asset.midBitmap && asset.midWidth && physicalDw <= asset.midWidth * 0.9);
    const srcDrawable = useMidMip
        ? asset.midBitmap!
        : (asset.baseBitmap || asset.baseCanvas);
    const srcW = useMidMip
        ? asset.midBitmap!.width
        : asset.baseWidth;
    const srcH = useMidMip
        ? asset.midBitmap!.height
        : asset.baseHeight;

    // Slice drawImage strictly to the visible viewport intersection for constant-time 120fps pan/zoom
    const visLeft = Math.max(0, dx);
    const visTop = Math.max(0, dy);
    const visRight = Math.min(w, dx + dw);
    const visBottom = Math.min(h, dy + dh);
    const srcPxPerUnit = srcW / Math.max(vb.width, 1e-4);
    const crispPxPerUnit = crisp ? crisp.pixelWidth / Math.max(crisp.w, 1e-4) : 0;
    const screenPxPerUnit = vp.scale * backingScale;
    const useCrisp = Boolean(
        crisp &&
        crispPxPerUnit >= srcPxPerUnit * 0.95 &&
        crispPxPerUnit >= screenPxPerUnit * 0.65
    );

    const crispRect = useCrisp && crisp ? {
        x: w / 2 + (crisp.x - vp.cx) * vp.scale,
        y: h / 2 + (crisp.y - vp.cy) * vp.scale,
        w: crisp.w * vp.scale,
        h: crisp.h * vp.scale,
    } : null;

    // Rock-solid multi-layer rendering: ALWAYS paint srcDrawable as the base sheet.
    // If bitmap is missing or throws (e.g. detached GPU texture), fall back to live vector graphics.
    let baseDrawn = false;
    if (visRight > visLeft && visBottom > visTop && dw > 0 && dh > 0 && srcDrawable) {
        try {
            const sx = ((visLeft - dx) / dw) * srcW;
            const sy = ((visTop - dy) / dh) * srcH;
            const sw = ((visRight - visLeft) / dw) * srcW;
            const sh = ((visBottom - visTop) / dh) * srcH;
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = moving ? 'low' : dw > w * 1.8 && !useCrisp ? 'medium' : 'high';
            ctx.drawImage(srcDrawable, sx, sy, sw, sh, visLeft, visTop, visRight - visLeft, visBottom - visTop);
            baseDrawn = true;
        } catch {
            baseDrawn = false;
        }
    }

    if (!baseDrawn && liveGraph) {
        renderLiveSchVectorSheet(ctx, w, h, vp, liveGraph);
    }

    // Overlay high-res crisp vector crop on top when available
    if (crispRect && crisp?.canvas) {
        try {
            const { x: cx1, y: cy1, w: cw1, h: ch1 } = crispRect;
            if (cx1 + cw1 > 0 && cy1 + ch1 > 0 && cx1 < w && cy1 < h) {
                ctx.imageSmoothingEnabled = true;
                ctx.imageSmoothingQuality = moving ? 'low' : 'high';
                ctx.drawImage(crisp.canvas, cx1, cy1, cw1, ch1);
            }
        } catch {
            // crisp crop failed or detached, base layer is already securely painted
        }
    }
    } // end if (!isDirtyFromSvg)

    if (spotlight && (selectedRef || selectedNet)) {
        ctx.save();
        ctx.fillStyle = 'rgba(8, 11, 17, 0.58)';
        ctx.fillRect(0, 0, w, h);
        ctx.restore();
    }

    if (selectedRef) {
        const primsList = primitivesMap.get(selectedRef.toUpperCase());
        if (primsList && primsList.length > 0) {
            for (const prims of primsList) drawSymbolHalo(ctx, w, h, vp, prims, '#2563EB');
        }
    }

    if (selectedNet) {
        // 1. Highlight ALL wire segments & connected pin terminals of this net end-to-end (native KiCad net highlight!)
        const selClusters = getClustersForNet(clusters, selectedNet);
        const selPins = getPinPointsForNet(netPinsMap, selectedNet);
        drawNetHighlight(ctx, w, h, vp, selClusters, selPins, '#2563EB', 2.8, false);

        // 2. Highlight all matching labels & power symbols with exact SVG vector primitives
        if (labels && labels.length > 0) {
            for (const lb of labels) {
                if (netNamesMatch(lb.name, selectedNet)) {
                    const isActive =
                        Boolean(activeNetPoint) &&
                        Math.hypot(lb.x - activeNetPoint!.x, lb.y - activeNetPoint!.y) < 2.5;
                    drawLabelHalo(ctx, w, h, vp, lb, isActive ? '#1D4ED8' : '#2563EB');
                }
            }
        }
        for (const primList of primitivesMap.values()) {
            for (const prim of primList) {
                if (prim.isPower && prim.value && netNamesMatch(prim.value, selectedNet)) {
                    drawSymbolHalo(ctx, w, h, vp, prim, '#2563EB');
                }
            }
        }
    }

    if (hoveredItem?.type === 'label' && hoveredItem.label) {
        if (!selectedNet || !netNamesMatch(hoveredItem.label.name, selectedNet)) {
            drawLabelHalo(ctx, w, h, vp, hoveredItem.label, '#38BDF8');
        }
    } else if (hoveredItem?.type === 'wire' && hoveredItem.cluster) {
        const hoverNet = hoveredItem.cluster.netName || `Net-${hoveredItem.cluster.id}`;
        if (!selectedNet || !netNamesMatch(hoverNet, selectedNet)) {
            const hoverClusters = getClustersForNet(clusters, hoverNet, hoveredItem.cluster);
            const hoverPins = getPinPointsForNet(netPinsMap, hoverNet);
            drawNetHighlight(ctx, w, h, vp, hoverClusters, hoverPins, '#38BDF8', 2.4, false);
        }
    } else if (hoveredItem?.type === 'component' && hoveredItem.sym) {
        const hoverRef = hoveredItem.sym.reference.toUpperCase();
        if (!selectedRef || hoverRef !== selectedRef.toUpperCase()) {
            const primsList = primitivesMap.get(hoverRef);
            if (primsList) {
                for (const prims of primsList) drawSymbolHalo(ctx, w, h, vp, prims, 'rgba(56, 189, 248, 0.9)');
            }
        }
    }

    ctx.restore();
}

export function resolveSchematicCursorHit(params: {
    clientX: number;
    clientY: number;
    container: HTMLElement | null;
    hasAsset: boolean;
    vp: CanvasViewportState;
    clipViewBox: SvgViewBox | null;
    clusters: SchematicWireCluster[];
    primitivesMap: Map<string, SchematicSymbolPrimitives[]>;
    symbolsMap: Map<string, ResolvedSchematicSymbol[]>;
    labels?: SchLabelAnchor[];
}): { px: number; py: number; wx: number; wy: number; hit: ReturnType<typeof findSchematicHitTarget> } | null {
    const { clientX, clientY, container, hasAsset, vp, clipViewBox, clusters, primitivesMap, symbolsMap, labels } = params;
    if (!container || !hasAsset) return null;
    const rect = container.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    const wx = vp.cx + (px - rect.width * 0.5) / vp.scale;
    const wy = vp.cy + (py - rect.height * 0.5) / vp.scale;
    if (clipViewBox && (wx < clipViewBox.minX || wx > clipViewBox.minX + clipViewBox.width || wy < clipViewBox.minY || wy > clipViewBox.minY + clipViewBox.height)) {
        return null;
    }
    return { px, py, wx, wy, hit: findSchematicHitTarget(wx, wy, vp.scale, clusters, primitivesMap, symbolsMap, labels) };
}


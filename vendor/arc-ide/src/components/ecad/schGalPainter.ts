import type {
    KicadSheetGraphResult,
    SchematicSymbolPrimitives,
    SchLabelAnchor,
} from './ecadSchTypes';
import {
    buildOrthogonalElbowPoints,
    KICAD_SCHEMATIC_GRID_MM,
    roundMm,
    snapToKicadGrid,
    type SchCadDraftState,
    type SchCadTool,
    type SchSelectedProperty,
    type SchSelectedWire,
    type SchSnapTarget,
} from './schCadTypes';
import { getLabelBounds } from './schematicCanvasRenderer';
import type { CanvasViewportState } from './useCanvasViewport';

function getPath2D(d: string): Path2D | null {
    if (typeof Path2D === 'undefined' || !d) return null;
    try {
        return new Path2D(d);
    } catch {
        return null;
    }
}

function applyPrimTransform(
    ctx: CanvasRenderingContext2D,
    tr: { deg: number; cx: number; cy: number } | null
): void {
    if (!tr) return;
    ctx.translate(tr.cx, tr.cy);
    ctx.rotate((tr.deg * Math.PI) / 180);
    ctx.translate(-tr.cx, -tr.cy);
}

/**
 * Renders the parsed KiCad S-expression schematic directly as crisp native 2D vectors
 * in authentic KiCad Eeschema colors. Used immediately (<5ms) after interactive edits
 * and Undo/Redo while the background kicad-cli SVG refresh completes.
 */
export function renderLiveSchVectorSheet(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    vp: CanvasViewportState,
    graph: KicadSheetGraphResult
): void {
    ctx.save();
    ctx.translate(w / 2 - vp.cx * vp.scale, h / 2 - vp.cy * vp.scale);
    ctx.scale(vp.scale, vp.scale);
    const px = 1 / Math.max(vp.scale, 1e-3);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // 1. Section frame dashed rectangles (graphicRects)
    if (graph.graphicRects && graph.graphicRects.length > 0) {
        ctx.save();
        ctx.strokeStyle = '#B91C1C';
        ctx.lineWidth = Math.max(0.22, 1.1 * px);
        ctx.setLineDash([1.6, 1.2]);
        for (const r of graph.graphicRects) {
            ctx.strokeRect(
                Math.min(r.x1, r.x2),
                Math.min(r.y1, r.y2),
                Math.abs(r.x2 - r.x1),
                Math.abs(r.y2 - r.y1)
            );
        }
        ctx.restore();
    }

    // 2. Graphic titles / notes (graphicTexts)
    if (graph.graphicTexts && graph.graphicTexts.length > 0) {
        ctx.save();
        ctx.fillStyle = '#1D4ED8';
        for (const gt of graph.graphicTexts) {
            const fs = gt.size > 0 ? gt.size * 1.15 : 1.6;
            ctx.save();
            ctx.translate(gt.x, gt.y);
            if (gt.angle) ctx.rotate((-gt.angle * Math.PI) / 180);
            ctx.font = `600 ${fs}px monospace`;
            ctx.textBaseline = 'bottom';
            ctx.textAlign = 'left';
            ctx.fillText(gt.text, 0, 0);
            ctx.restore();
        }
        ctx.restore();
    }

    // 3. Component & power symbol bodies + pin stubs + Ref/Value properties
    const strokeW = Math.max(0.18, 1.15 * px);
    for (const primList of graph.symbolPrimitives.values()) {
        for (const prim of primList) {
            // Filled backgrounds first
            for (const r of prim.rects) {
                ctx.save();
                applyPrimTransform(ctx, r.transform);
                if (r.filled) {
                    ctx.fillStyle = '#FFFFC2';
                    ctx.fillRect(r.x, r.y, r.w, r.h);
                }
                ctx.strokeStyle = '#840000';
                ctx.lineWidth = strokeW;
                ctx.strokeRect(r.x, r.y, r.w, r.h);
                ctx.restore();
            }
            for (const c of prim.circles) {
                ctx.save();
                applyPrimTransform(ctx, c.transform);
                ctx.beginPath();
                ctx.arc(c.cx, c.cy, c.r, 0, Math.PI * 2);
                if (c.filled) {
                    ctx.fillStyle = '#FFFFC2';
                    ctx.fill();
                }
                ctx.strokeStyle = '#840000';
                ctx.lineWidth = strokeW;
                ctx.stroke();
                ctx.restore();
            }
            for (const p of prim.paths) {
                const path = getPath2D(p.d);
                if (!path) continue;
                ctx.save();
                applyPrimTransform(ctx, p.transform);
                if (p.filled) {
                    ctx.fillStyle = '#FFFFC2';
                    ctx.fill(path);
                }
                ctx.strokeStyle = '#840000';
                ctx.lineWidth = strokeW;
                ctx.stroke(path);
                ctx.restore();
            }
            ctx.strokeStyle = '#840000';
            ctx.lineWidth = strokeW;
            for (const l of prim.lines) {
                ctx.save();
                applyPrimTransform(ctx, l.transform);
                ctx.beginPath();
                ctx.moveTo(l.x1, l.y1);
                ctx.lineTo(l.x2, l.y2);
                ctx.stroke();
                ctx.restore();
            }

            // Visible symbol property fields (Reference, Value)
            if (prim.properties && prim.properties.length > 0) {
                ctx.fillStyle = '#006464';
                ctx.font = '500 1.45px monospace';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                for (const prop of prim.properties) {
                    if (prop.hidden || !prop.text) continue;
                    ctx.save();
                    ctx.translate(prop.x, prop.y);
                    if (prop.angle === 90 || prop.angle === 270) {
                        ctx.rotate(-Math.PI / 2);
                    }
                    ctx.fillText(prop.text, 0, 0);
                    ctx.restore();
                }
            }
        }
    }

    // 4. Wires (authentic KiCad green #008400)
    if (graph.segments.length > 0) {
        ctx.strokeStyle = '#008400';
        ctx.lineWidth = Math.max(0.18, 1.25 * px);
        ctx.beginPath();
        for (const s of graph.segments) {
            ctx.moveTo(s.x1, s.y1);
            ctx.lineTo(s.x2, s.y2);
        }
        ctx.stroke();
    }

    // 5. Junction dots (#008400)
    if (graph.junctions && graph.junctions.length > 0) {
        ctx.fillStyle = '#008400';
        for (const j of graph.junctions) {
            ctx.beginPath();
            ctx.arc(j.x, j.y, 0.48, 0, Math.PI * 2);
            ctx.fill();
        }
    }

    // 6. No-connect X marks (#000084)
    if (graph.noConnects && graph.noConnects.length > 0) {
        ctx.strokeStyle = '#000084';
        ctx.lineWidth = Math.max(0.18, 1.2 * px);
        const r = 0.62;
        ctx.beginPath();
        for (const nc of graph.noConnects) {
            ctx.moveTo(nc.x - r, nc.y - r);
            ctx.lineTo(nc.x + r, nc.y + r);
            ctx.moveTo(nc.x + r, nc.y - r);
            ctx.lineTo(nc.x - r, nc.y + r);
        }
        ctx.stroke();
    }

    // 7. Net labels & Global labels honoring exact KiCad bounds
    if (graph.labels && graph.labels.length > 0) {
        for (const lb of graph.labels) {
            const b = getLabelBounds(lb);
            const isGlobal = lb.kind === 'global_label' || lb.kind === 'hierarchical_label';
            const fs = lb.fontSize && lb.fontSize > 0 ? lb.fontSize * 1.08 : 1.38;
            const cx = (b.minX + b.maxX) / 2;
            const cy = (b.minY + b.maxY) / 2;
            const isVert = Math.abs((((lb.angle || 0) % 360) + 360) % 360 - 90) < 30 ||
                Math.abs((((lb.angle || 0) % 360) + 360) % 360 - 270) < 30;

            if (isGlobal) {
                ctx.fillStyle = '#F5F4EF';
                ctx.fillRect(b.minX, b.minY, b.maxX - b.minX, b.maxY - b.minY);
                ctx.strokeStyle = '#840000';
                ctx.lineWidth = Math.max(0.16, 1.1 * px);
                ctx.strokeRect(b.minX, b.minY, b.maxX - b.minX, b.maxY - b.minY);
            }

            ctx.save();
            ctx.translate(cx, cy);
            if (isVert) ctx.rotate(-Math.PI / 2);
            ctx.fillStyle = isGlobal ? '#840000' : '#000000';
            ctx.font = `500 ${fs}px monospace`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(lb.name, 0, 0);
            ctx.restore();
        }
    }

    ctx.restore();
}

function drawDragGhostSymbol(
    ctx: CanvasRenderingContext2D,
    prim: SchematicSymbolPrimitives,
    dx: number,
    dy: number
): void {
    ctx.save();
    ctx.translate(dx, dy);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#38BDF8';
    ctx.lineWidth = 0.28;
    for (const r of prim.rects) {
        ctx.strokeRect(r.x, r.y, r.w, r.h);
    }
    for (const c of prim.circles) {
        ctx.beginPath();
        ctx.arc(c.cx, c.cy, c.r, 0, Math.PI * 2);
        ctx.stroke();
    }
    for (const p of prim.paths) {
        const path = getPath2D(p.d);
        if (path) ctx.stroke(path);
    }
    for (const l of prim.lines) {
        ctx.beginPath();
        ctx.moveTo(l.x1, l.y1);
        ctx.lineTo(l.x2, l.y2);
        ctx.stroke();
    }
    ctx.restore();
}

function drawDragWirePreview(
    ctx: CanvasRenderingContext2D,
    graph: KicadSheetGraphResult,
    draft: SchCadDraftState,
    gridStepMm = KICAD_SCHEMATIC_GRID_MM
): void {
    if (draft.symbolDrag) {
        const { reference, dx, dy, rubberBand } = draft.symbolDrag;
        if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) return;
        const prims = graph.symbolPrimitives.get(reference.toUpperCase()) || [];
        for (const prim of prims) {
            drawDragGhostSymbol(ctx, prim, dx, dy);
        }
        if (!rubberBand) return;
        const movedPins: Array<{ ox: number; oy: number; nx: number; ny: number }> = [];
        for (const p of prims) {
            for (const pin of p.pins || []) {
                movedPins.push({ ox: pin.x, oy: pin.y, nx: roundMm(pin.x + dx), ny: roundMm(pin.y + dy) });
            }
        }
        ctx.strokeStyle = '#0EA5E9';
        ctx.lineWidth = 0.26;
        ctx.beginPath();
        for (const s of graph.segments) {
            let p1 = { x: s.x1, y: s.y1 };
            let p2 = { x: s.x2, y: s.y2 };
            let m1 = false;
            let m2 = false;
            for (const pin of movedPins) {
                if (!m1 && Math.hypot(p1.x - pin.ox, p1.y - pin.oy) <= 0.12) {
                    p1 = { x: pin.nx, y: pin.ny };
                    m1 = true;
                }
                if (!m2 && Math.hypot(p2.x - pin.ox, p2.y - pin.oy) <= 0.12) {
                    p2 = { x: pin.nx, y: pin.ny };
                    m2 = true;
                }
            }
            if (!m1 && !m2) continue;
            ctx.moveTo(p1.x, p1.y);
            if (!m1 || !m2) {
                const elbow = m1 ? { x: p1.x, y: p2.y } : { x: p2.x, y: p1.y };
                ctx.lineTo(elbow.x, elbow.y);
            }
            ctx.lineTo(p2.x, p2.y);
        }
        ctx.stroke();
        return;
    }

    if (draft.wireDrag) {
        const { seg, mode, cornerX, cornerY, toX, toY, dx, dy } = draft.wireDrag;
        const isHoriz = Math.abs(seg.y1 - seg.y2) <= Math.abs(seg.x1 - seg.x2);
        const sdx = isHoriz ? 0 : snapToKicadGrid(dx, gridStepMm);
        const sdy = isHoriz ? snapToKicadGrid(dy, gridStepMm) : 0;
        const newA = { x: roundMm(seg.x1 + sdx), y: roundMm(seg.y1 + sdy) };
        const newB = { x: roundMm(seg.x2 + sdx), y: roundMm(seg.y2 + sdy) };
        ctx.strokeStyle = '#0EA5E9';
        ctx.lineWidth = 0.32;
        ctx.beginPath();
        for (const s of graph.segments) {
            const isTarget =
                Math.hypot(s.x1 - seg.x1, s.y1 - seg.y1) <= 0.12 &&
                Math.hypot(s.x2 - seg.x2, s.y2 - seg.y2) <= 0.12;
            if (mode === 'p1' && isTarget) {
                ctx.moveTo(toX, toY);
                ctx.lineTo(s.x2, s.y2);
            } else if (mode === 'p2' && isTarget) {
                ctx.moveTo(s.x1, s.y1);
                ctx.lineTo(toX, toY);
            } else if (mode === 'corner' && cornerX !== undefined && cornerY !== undefined) {
                const m1 = Math.hypot(s.x1 - cornerX, s.y1 - cornerY) <= 0.12;
                const m2 = Math.hypot(s.x2 - cornerX, s.y2 - cornerY) <= 0.12;
                if (m1 || m2) {
                    ctx.moveTo(m1 ? toX : s.x1, m1 ? toY : s.y1);
                    ctx.lineTo(m2 ? toX : s.x2, m2 ? toY : s.y2);
                }
            } else if (mode === 'slide') {
                if (isTarget) {
                    ctx.moveTo(newA.x, newA.y);
                    ctx.lineTo(newB.x, newB.y);
                }
            }
        }
        ctx.stroke();
    }
}

/**
 * Renders live CAD overlays cleanly: active drag ghosts, orthogonal wire drawing preview,
 * and placement snap target ring.
 */
export function renderSchematicCadOverlays(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    vp: CanvasViewportState,
    activeTool: SchCadTool,
    snapTarget: SchSnapTarget | null,
    _selectedWire: SchSelectedWire | null,
    _selectedLabel: SchLabelAnchor | null,
    _selectedProp: SchSelectedProperty | null,
    draft: SchCadDraftState,
    graph?: KicadSheetGraphResult | null,
    gridStepMm = KICAD_SCHEMATIC_GRID_MM
): void {
    ctx.save();
    ctx.translate(w / 2 - vp.cx * vp.scale, h / 2 - vp.cy * vp.scale);
    ctx.scale(vp.scale, vp.scale);
    const px = 1 / Math.max(vp.scale, 1e-3);

    if (graph && (draft.symbolDrag || draft.wireDrag)) {
        drawDragWirePreview(ctx, graph, draft, gridStepMm);
    }

    if (draft.labelDrag) {
        const dx = draft.labelDrag.toX - draft.labelDrag.label.x;
        const dy = draft.labelDrag.toY - draft.labelDrag.label.y;
        if (Math.abs(dx) >= 0.01 || Math.abs(dy) >= 0.01) {
            const prims = draft.labelDrag.label.primitives;
            if (prims && (prims.paths.length > 0 || prims.rects.length > 0 || prims.textPaths.length > 0)) {
                ctx.save();
                ctx.translate(dx, dy);
                ctx.lineCap = 'round';
                ctx.lineJoin = 'round';
                ctx.strokeStyle = '#38BDF8';
                ctx.lineWidth = Math.max(0.24, 1.8 * px);
                for (const r of prims.rects) ctx.strokeRect(r.x, r.y, r.w, r.h);
                for (const p of prims.paths) {
                    const path = getPath2D(p.d);
                    if (path) ctx.stroke(path);
                }
                for (const l of prims.lines) {
                    ctx.beginPath();
                    ctx.moveTo(l.x1, l.y1);
                    ctx.lineTo(l.x2, l.y2);
                    ctx.stroke();
                }
                ctx.lineWidth = Math.max(0.18, 1.45 * px);
                for (const tp of prims.textPaths) {
                    const path = getPath2D(tp.d);
                    if (path) ctx.stroke(path);
                }
                ctx.restore();
            } else {
                const movedLb: SchLabelAnchor = {
                    ...draft.labelDrag.label,
                    x: draft.labelDrag.toX,
                    y: draft.labelDrag.toY,
                };
                const b = getLabelBounds(movedLb);
                ctx.strokeStyle = '#38BDF8';
                ctx.lineWidth = Math.max(0.2, 1.5 * px);
                ctx.strokeRect(b.minX, b.minY, b.maxX - b.minX, b.maxY - b.minY);
            }
        }
    }

    if (draft.wireRoute && draft.wireRoute.points.length > 0) {
        const pts = draft.wireRoute.points;
        const last = pts[pts.length - 1];
        const preview = buildOrthogonalElbowPoints(last, draft.wireRoute.cursor, draft.wireRoute.hvFirst);
        ctx.strokeStyle = '#16A34A';
        ctx.lineWidth = Math.max(0.32, 2.2 * px);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        for (let i = 1; i < preview.length; i++) ctx.lineTo(preview[i].x, preview[i].y);
        ctx.stroke();
    }

    if (snapTarget && (activeTool !== 'select' || draft.wireDrag || draft.wireRoute || draft.symbolDrag || draft.labelDrag)) {
        const isMagnetic = snapTarget.kind !== 'grid';
        const r = isMagnetic ? Math.max(0.85, 6.2 * px) : Math.max(0.42, 3.2 * px);
        ctx.strokeStyle =
            snapTarget.kind === 'pin'
                ? '#10B981'
                : isMagnetic
                  ? '#38BDF8'
                  : 'rgba(37, 99, 235, 0.55)';
        ctx.lineWidth = Math.max(0.22, 1.8 * px);
        ctx.beginPath();
        ctx.arc(snapTarget.x, snapTarget.y, r, 0, Math.PI * 2);
        ctx.stroke();
    }

    ctx.restore();
}

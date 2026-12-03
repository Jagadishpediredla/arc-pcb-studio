import {
    distanceToSegment,
    type KicadSheetGraphResult,
    type SchematicSymbolPrimitives,
    type SchematicWireSegment,
    type SchLabelAnchor,
} from './ecadSchTypes';
import {
    KICAD_SCHEMATIC_GRID_MM,
    roundMm,
    snapToKicadGrid,
    type SchSelectedProperty,
    type SchSelectedWire,
    type SchSnapTarget,
} from './schCadTypes';
import { getLabelBounds } from './schematicCanvasRenderer';

export type SchInteractiveHit =
    | { type: 'wire'; seg: SchematicWireSegment; netName?: string; nearHandle?: 'p1' | 'p2' | 'corner' | 'slide'; cornerX?: number; cornerY?: number }
    | { type: 'wire_handle'; seg: SchematicWireSegment; mode: 'p1' | 'p2' | 'corner' | 'slide'; cornerX?: number; cornerY?: number }
    | { type: 'symbol'; prim: SchematicSymbolPrimitives }
    | { type: 'label'; label: SchLabelAnchor }
    | { type: 'property'; prop: SchSelectedProperty }
    | { type: 'junction'; x: number; y: number }
    | { type: 'no_connect'; x: number; y: number };

function projectPointOnSegment(px: number, py: number, s: SchematicWireSegment): { x: number; y: number; dist: number } {
    const dx = s.x2 - s.x1;
    const dy = s.y2 - s.y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 1e-6) return { x: s.x1, y: s.y1, dist: Math.hypot(px - s.x1, py - s.y1) };
    const t = Math.max(0, Math.min(1, ((px - s.x1) * dx + (py - s.y1) * dy) / lenSq));
    const x = roundMm(s.x1 + t * dx);
    const y = roundMm(s.y1 + t * dy);
    return { x, y, dist: Math.hypot(px - x, py - y) };
}

export function findNearestSnapTarget(
    wx: number,
    wy: number,
    scale: number,
    graph: KicadSheetGraphResult | null,
    gridStepMm = KICAD_SCHEMATIC_GRID_MM
): SchSnapTarget {
    const snapRadius = Math.max(1.0, Math.min(2.6, 14 / Math.max(scale, 1e-3)));
    if (graph) {
        let bestPin: { x: number; y: number; label: string; d: number } | null = null;
        for (const p of graph.compPins || []) {
            const d = Math.hypot(wx - p.x, wy - p.y);
            if (d <= snapRadius && (!bestPin || d < bestPin.d)) {
                bestPin = { x: p.x, y: p.y, label: `${p.ref}.${p.pin} (${p.pinName})`, d };
            }
        }
        for (const pp of graph.powerPins || []) {
            const d = Math.hypot(wx - pp.x, wy - pp.y);
            if (d <= snapRadius && (!bestPin || d < bestPin.d)) {
                bestPin = { x: pp.x, y: pp.y, label: pp.name, d };
            }
        }
        if (bestPin) {
            return { x: bestPin.x, y: bestPin.y, kind: 'pin', label: bestPin.label };
        }

        let bestVertex: { x: number; y: number; d: number } | null = null;
        for (const s of graph.segments) {
            for (const pt of [{ x: s.x1, y: s.y1 }, { x: s.x2, y: s.y2 }]) {
                const d = Math.hypot(wx - pt.x, wy - pt.y);
                if (d <= snapRadius * 0.85 && (!bestVertex || d < bestVertex.d)) {
                    bestVertex = { x: pt.x, y: pt.y, d };
                }
            }
        }
        if (bestVertex) {
            return { x: bestVertex.x, y: bestVertex.y, kind: 'wire_vertex', label: 'Wire vertex' };
        }

        let bestBody: { x: number; y: number; d: number } | null = null;
        for (const s of graph.segments) {
            const proj = projectPointOnSegment(wx, wy, s);
            if (proj.dist <= snapRadius * 0.7 && (!bestBody || proj.dist < bestBody.d)) {
                bestBody = { x: snapToKicadGrid(proj.x, gridStepMm), y: snapToKicadGrid(proj.y, gridStepMm), d: proj.dist };
            }
        }
        if (bestBody) {
            return { x: roundMm(bestBody.x), y: roundMm(bestBody.y), kind: 'wire_body', label: 'Wire T-junction' };
        }
    }

    return {
        x: roundMm(snapToKicadGrid(wx, gridStepMm)),
        y: roundMm(snapToKicadGrid(wy, gridStepMm)),
        kind: 'grid',
    };
}

function countSharedEndpoints(pt: { x: number; y: number }, segments: SchematicWireSegment[]): number {
    let count = 0;
    for (const s of segments) {
        if (Math.hypot(s.x1 - pt.x, s.y1 - pt.y) <= 0.12 || Math.hypot(s.x2 - pt.x, s.y2 - pt.y) <= 0.12) {
            count++;
        }
    }
    return count;
}

export function findInteractiveCadTarget(
    wx: number,
    wy: number,
    scale: number,
    graph: KicadSheetGraphResult | null,
    selectedWire: SchSelectedWire | null
): SchInteractiveHit | null {
    if (!graph) return null;
    const handleTol = Math.max(0.85, Math.min(2.0, 10 / Math.max(scale, 1e-3)));
    const wireTol = Math.max(0.85, Math.min(2.2, 9 / Math.max(scale, 1e-3)));

    // 0. Labels first when directly inside their exact KiCad directional bounds
    const labelPad = Math.min(1.0, Math.max(0.45, 4 / Math.max(scale, 0.1)));
    for (const lb of graph.labels || []) {
        const b = getLabelBounds(lb);
        if (wx >= b.minX - labelPad && wx <= b.maxX + labelPad && wy >= b.minY - labelPad && wy <= b.maxY + labelPad) {
            return { type: 'label', label: lb };
        }
    }

    // 1. Wires for accurate single-click net selection & segment dragging
    let bestWire: { seg: SchematicWireSegment; dist: number; netName?: string } | null = null;
    for (const cluster of graph.clusters) {
        for (const s of cluster.segments) {
            const d = distanceToSegment(wx, wy, s.x1, s.y1, s.x2, s.y2);
            if (d <= wireTol && (!bestWire || d < bestWire.dist)) {
                bestWire = { seg: s, dist: d, netName: cluster.netName || `Net-${cluster.id}` };
            }
        }
    }
    if (bestWire) {
        const s = bestWire.seg;
        const d1 = Math.hypot(wx - s.x1, wy - s.y1);
        const d2 = Math.hypot(wx - s.x2, wy - s.y2);
        if (d1 <= handleTol) {
            const shared = countSharedEndpoints({ x: s.x1, y: s.y1 }, graph.segments) >= 2;
            return {
                type: 'wire',
                seg: s,
                netName: bestWire.netName,
                nearHandle: shared ? 'corner' : 'p1',
                cornerX: s.x1,
                cornerY: s.y1,
            };
        }
        if (d2 <= handleTol) {
            const shared = countSharedEndpoints({ x: s.x2, y: s.y2 }, graph.segments) >= 2;
            return {
                type: 'wire',
                seg: s,
                netName: bestWire.netName,
                nearHandle: shared ? 'corner' : 'p2',
                cornerX: s.x2,
                cornerY: s.y2,
            };
        }
        return { type: 'wire', seg: s, netName: bestWire.netName, nearHandle: 'slide' };
    }

    if (selectedWire) {
        const s = selectedWire.seg;
        const d1 = Math.hypot(wx - s.x1, wy - s.y1);
        const d2 = Math.hypot(wx - s.x2, wy - s.y2);
        if (d1 <= handleTol) {
            const shared = countSharedEndpoints({ x: s.x1, y: s.y1 }, graph.segments) >= 2;
            return { type: 'wire_handle', seg: s, mode: shared ? 'corner' : 'p1', cornerX: s.x1, cornerY: s.y1 };
        }
        if (d2 <= handleTol) {
            const shared = countSharedEndpoints({ x: s.x2, y: s.y2 }, graph.segments) >= 2;
            return { type: 'wire_handle', seg: s, mode: shared ? 'corner' : 'p2', cornerX: s.x2, cornerY: s.y2 };
        }
    }

    // 2. Symbols (includes power symbols +5V, VCC, GND, PWR_FLAG — prioritized smallest area first)
    let bestSym: { prim: SchematicSymbolPrimitives; area: number } | null = null;
    for (const list of graph.symbolPrimitives.values()) {
        for (const prim of list) {
            const pad = 0.55;
            if (wx >= prim.minX - pad && wx <= prim.maxX + pad && wy >= prim.minY - pad && wy <= prim.maxY + pad) {
                const area = prim.width * prim.height;
                if (!bestSym || area < bestSym.area) {
                    bestSym = { prim, area };
                }
            }
        }
    }
    if (bestSym) {
        return { type: 'symbol', prim: bestSym.prim };
    }

    // 4. Junctions & no-connects
    for (const j of graph.junctions || []) {
        if (Math.hypot(wx - j.x, wy - j.y) <= handleTol * 0.85) {
            return { type: 'junction', x: j.x, y: j.y };
        }
    }
    for (const nc of graph.noConnects || []) {
        if (Math.hypot(wx - nc.x, wy - nc.y) <= handleTol) {
            return { type: 'no_connect', x: nc.x, y: nc.y };
        }
    }

    return null;
}

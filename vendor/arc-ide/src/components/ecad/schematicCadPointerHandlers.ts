import type React from 'react';
import { netNamesMatch, type KicadSheetGraphResult, type SchLabelAnchor } from './ecadSchTypes';
import {
    buildOrthogonalElbowPoints,
    roundMm,
    type SchCadDraftState,
    type SchCadTool,
    type SchSelectedProperty,
    type SchSelectedWire,
    type SchSnapTarget,
} from './schCadTypes';
import { findInteractiveCadTarget, findNearestSnapTarget } from './schematicCadHitTest';
import type { PendingLabelDialogState } from './useSchematicCadController';

export interface CadPointerContext {
    tool: SchCadTool;
    scale: number;
    gridStepMm: number;
    graph: KicadSheetGraphResult | null;
    selectedNet: string | null;
    selectedWire: SchSelectedWire | null;
    draftRef: React.MutableRefObject<SchCadDraftState>;
    dragOriginRef: React.MutableRefObject<{ wx: number; wy: number; moved: boolean } | null>;
    setSnapTarget: (s: SchSnapTarget | null) => void;
    setSelectedWire: (w: SchSelectedWire | null) => void;
    setSelectedLabel: (l: SchLabelAnchor | null) => void;
    setSelectedProp: (p: SchSelectedProperty | null) => void;
    setLabelDialog: (d: PendingLabelDialogState | null) => void;
    selectRef: (r: string | null) => void;
    selectNet: (n: string | null) => void;
    runInteractiveEdit: (op: Record<string, unknown>) => Promise<void>;
    scheduleDraw: (immediate?: boolean) => void;
}

export function handleCadPointerDown(
    wx: number,
    wy: number,
    altKey: boolean,
    ctx: CadPointerContext
): boolean {
    const snap = findNearestSnapTarget(wx, wy, ctx.scale, ctx.graph, ctx.gridStepMm);
    ctx.setSnapTarget(snap);
    const { tool, draftRef } = ctx;

    if (tool === 'wire') {
        const curRoute = draftRef.current.wireRoute;
        if (!curRoute) {
            draftRef.current = {
                wireRoute: { points: [{ x: snap.x, y: snap.y }], cursor: { x: snap.x, y: snap.y }, hvFirst: true },
            };
            ctx.scheduleDraw(true);
            return true;
        }
        const last = curRoute.points[curRoute.points.length - 1];
        const segPts = buildOrthogonalElbowPoints(last, { x: snap.x, y: snap.y }, curRoute.hvFirst);
        const merged = [...curRoute.points, ...segPts.slice(1)];
        if (snap.kind === 'pin' || snap.kind === 'wire_vertex' || snap.kind === 'wire_body') {
            draftRef.current = {};
            ctx.scheduleDraw(true);
            if (merged.length >= 2) {
                void ctx.runInteractiveEdit({ action: 'add_wire_path', points: merged.map((p) => [p.x, p.y]) });
            }
            return true;
        }
        draftRef.current = {
            wireRoute: { points: merged, cursor: { x: snap.x, y: snap.y }, hvFirst: curRoute.hvFirst },
        };
        ctx.scheduleDraw(true);
        return true;
    }

    if (tool === 'junction') {
        void ctx.runInteractiveEdit({ action: 'toggle_junction', x: snap.x, y: snap.y });
        return true;
    }
    if (tool === 'no_connect') {
        void ctx.runInteractiveEdit({ action: 'toggle_no_connect', x: snap.x, y: snap.y });
        return true;
    }
    if (tool === 'label' || tool === 'global_label') {
        ctx.setLabelDialog({
            kind: tool,
            x: snap.x,
            y: snap.y,
            angle: 0,
            initialText: tool === 'global_label' ? 'NET_1' : 'SIG_1',
        });
        return true;
    }

    const hit = findInteractiveCadTarget(wx, wy, ctx.scale, ctx.graph, ctx.selectedWire);

    if (tool === 'delete') {
        if (hit?.type === 'wire' || hit?.type === 'wire_handle') {
            void ctx.runInteractiveEdit({
                action: 'delete_wire_segment',
                x1: hit.seg.x1, y1: hit.seg.y1, x2: hit.seg.x2, y2: hit.seg.y2,
            });
            return true;
        }
        if (hit?.type === 'label') {
            void ctx.runInteractiveEdit({
                action: 'delete_label',
                text: hit.label.name, x: hit.label.x, y: hit.label.y,
            });
            return true;
        }
        if (hit?.type === 'junction') {
            void ctx.runInteractiveEdit({ action: 'toggle_junction', x: hit.x, y: hit.y });
            return true;
        }
        if (hit?.type === 'no_connect') {
            void ctx.runInteractiveEdit({ action: 'toggle_no_connect', x: hit.x, y: hit.y });
            return true;
        }
        if (hit?.type === 'symbol') {
            void ctx.runInteractiveEdit({ action: 'delete_symbol', reference: hit.prim.reference });
            return true;
        }
        return false;
    }

    // In 'select' mode: let canvas pan seamlessly unless user is dragging a wire/symbol/label with Alt or directly
    // Only capture drag when clicking an element; simple clicks let SchematicViewer handle clean KiCad net/symbol selection!
    if (!hit) return false;
    ctx.dragOriginRef.current = { wx, wy, moved: false };

    if (hit.type === 'wire_handle' || hit.type === 'wire') {
        const seg = hit.seg;
        const mode = hit.type === 'wire_handle' ? hit.mode : hit.nearHandle || 'slide';
        ctx.setSelectedWire({ seg, netName: hit.type === 'wire' ? hit.netName : ctx.selectedWire?.netName });
        ctx.setSelectedLabel(null);
        ctx.setSelectedProp(null);
        draftRef.current = {
            wireDrag: {
                seg,
                mode,
                cornerX: hit.cornerX,
                cornerY: hit.cornerY,
                toX: hit.cornerX ?? seg.x1,
                toY: hit.cornerY ?? seg.y1,
                dx: 0,
                dy: 0,
            },
        };
        return true;
    }

    if (hit.type === 'label') {
        ctx.setSelectedLabel(hit.label);
        ctx.setSelectedWire(null);
        ctx.setSelectedProp(null);
        draftRef.current = { labelDrag: { label: hit.label, toX: hit.label.x, toY: hit.label.y } };
        return true;
    }

    if (hit.type === 'symbol') {
        ctx.setSelectedWire(null);
        ctx.setSelectedLabel(null);
        ctx.setSelectedProp(null);
        draftRef.current = {
            symbolDrag: {
                reference: hit.prim.reference,
                atX: hit.prim.atX ?? hit.prim.cx,
                atY: hit.prim.atY ?? hit.prim.cy,
                dx: 0,
                dy: 0,
                rubberBand: !altKey,
            },
        };
        return true;
    }

    return false;
}

export function handleCadPointerUp(ctx: CadPointerContext): boolean {
    const origin = ctx.dragOriginRef.current;
    ctx.dragOriginRef.current = null;
    const draft = ctx.draftRef.current;

    if (draft.symbolDrag) {
        const { reference, atX, atY, dx, dy, rubberBand } = draft.symbolDrag;
        ctx.draftRef.current = {};
        ctx.scheduleDraw(true);
        if (origin?.moved && (Math.abs(dx) >= 0.05 || Math.abs(dy) >= 0.05)) {
            void ctx.runInteractiveEdit({
                action: 'move_symbol',
                reference,
                to_x: roundMm(atX + dx),
                to_y: roundMm(atY + dy),
                rubber_band: rubberBand,
                grid_mm: ctx.gridStepMm,
            });
            return true;
        }
        return false;
    }

    if (draft.propertyDrag) {
        const { reference, key, toX, toY, angle } = draft.propertyDrag;
        ctx.draftRef.current = {};
        ctx.scheduleDraw(true);
        if (origin?.moved) {
            void ctx.runInteractiveEdit({
                action: 'move_symbol_property',
                reference,
                field: key,
                to_x: toX,
                to_y: toY,
                angle,
            });
            return true;
        }
        return false;
    }

    if (draft.labelDrag) {
        const { label, toX, toY } = draft.labelDrag;
        ctx.draftRef.current = {};
        ctx.scheduleDraw(true);
        if (origin?.moved && (Math.abs(toX - label.x) >= 0.05 || Math.abs(toY - label.y) >= 0.05)) {
            void ctx.runInteractiveEdit({
                action: 'upsert_label',
                kind: label.kind,
                text: label.name,
                x: toX,
                y: toY,
                angle: label.angle || 0,
                old_x: label.x,
                old_y: label.y,
                old_text: label.name,
            });
            ctx.setSelectedLabel({ ...label, x: toX, y: toY });
            return true;
        }
        // Simple click (not drag) falls through to SchematicViewer's unified handleCanvasClick so
        // canonical net resolution, exact clicked occurrence tracking, and zero-jump selection stay consistent.
        if (!origin?.moved && label.name && netNamesMatch(ctx.selectedNet, label.name)) {
            ctx.setSelectedLabel(null);
        }
        return false;
    }

    if (draft.wireDrag) {
        const { seg, mode, cornerX, cornerY, toX, toY, dx, dy } = draft.wireDrag;
        ctx.draftRef.current = {};
        ctx.scheduleDraw(true);
        if (!origin?.moved) {
            ctx.setSelectedWire(null);
            return false;
        }
        if (mode === 'p1' || mode === 'p2') {
            void ctx.runInteractiveEdit({
                action: 'move_wire_endpoint',
                old_x1: seg.x1,
                old_y1: seg.y1,
                old_x2: seg.x2,
                old_y2: seg.y2,
                endpoint_index: mode === 'p1' ? 0 : 1,
                new_x: toX,
                new_y: toY,
            });
            ctx.setSelectedWire(null);
            return true;
        }
        if (mode === 'corner' && cornerX !== undefined && cornerY !== undefined) {
            void ctx.runInteractiveEdit({
                action: 'move_wire_vertex',
                old_x: cornerX,
                old_y: cornerY,
                new_x: toX,
                new_y: toY,
            });
            ctx.setSelectedWire(null);
            return true;
        }
        if (mode === 'slide' && (Math.abs(dx) >= 0.05 || Math.abs(dy) >= 0.05)) {
            void ctx.runInteractiveEdit({
                action: 'slide_wire_segment',
                x1: seg.x1,
                y1: seg.y1,
                x2: seg.x2,
                y2: seg.y2,
                delta_x: dx,
                delta_y: dy,
            });
            ctx.setSelectedWire(null);
            return true;
        }
    }
    return false;
}

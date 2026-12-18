import type { SchematicWireSegment, SchLabelAnchor } from './ecadSchTypes';

export type SchCadTool =
    | 'select'
    | 'wire'
    | 'label'
    | 'global_label'
    | 'junction'
    | 'no_connect'
    | 'delete';

export type SchRenderMode = 'gal_vector' | 'hybrid_svg';

export interface SchSnapTarget {
    x: number;
    y: number;
    kind: 'pin' | 'wire_vertex' | 'wire_body' | 'grid';
    label?: string;
}

export interface SchSelectedWire {
    seg: SchematicWireSegment;
    netName?: string;
}

export interface SchSelectedProperty {
    reference: string;
    key: string;
    text: string;
    x: number;
    y: number;
    angle: number;
}

export interface SchCadDraftState {
    symbolDrag?: {
        reference: string;
        atX: number;
        atY: number;
        dx: number;
        dy: number;
        rubberBand: boolean;
    };
    propertyDrag?: {
        reference: string;
        key: string;
        text: string;
        toX: number;
        toY: number;
        angle: number;
    };
    wireDrag?: {
        seg: SchematicWireSegment;
        mode: 'p1' | 'p2' | 'corner' | 'slide';
        cornerX?: number;
        cornerY?: number;
        toX: number;
        toY: number;
        dx: number;
        dy: number;
    };
    labelDrag?: {
        label: SchLabelAnchor;
        toX: number;
        toY: number;
    };
    wireRoute?: {
        points: Array<{ x: number; y: number }>;
        cursor: { x: number; y: number };
        hvFirst: boolean;
    };
}

export type SchGridStyle = 'dots' | 'lines';

export interface KicadGridPreset {
    mm: number;
    label: string;
    imperial: string;
}

export const KICAD_GRID_PRESETS: KicadGridPreset[] = [
    { mm: 2.54, label: '2.54 mm', imperial: '100 mil' },
    { mm: 1.27, label: '1.27 mm', imperial: '50 mil' },
    { mm: 0.635, label: '0.635 mm', imperial: '25 mil' },
    { mm: 0.254, label: '0.254 mm', imperial: '10 mil' },
];

export const KICAD_SCHEMATIC_GRID_MM = 1.27;

export function snapToKicadGrid(v: number, step = KICAD_SCHEMATIC_GRID_MM): number {
    return Math.round((v / step) * 1) * step;
}

export function roundMm(v: number): number {
    return Math.round(v * 1000) / 1000;
}

export function buildOrthogonalElbowPoints(
    from: { x: number; y: number },
    to: { x: number; y: number },
    hvFirst: boolean
): Array<{ x: number; y: number }> {
    const fx = roundMm(from.x);
    const fy = roundMm(from.y);
    const tx = roundMm(to.x);
    const ty = roundMm(to.y);
    if (Math.abs(fx - tx) < 0.02 || Math.abs(fy - ty) < 0.02) {
        return [{ x: fx, y: fy }, { x: tx, y: ty }];
    }
    const elbow = hvFirst ? { x: tx, y: fy } : { x: fx, y: ty };
    return [{ x: fx, y: fy }, elbow, { x: tx, y: ty }];
}

import type { EcadNetlistData } from '../../stores/ecad/ecadTypes';

/**
 * Normalizes a KiCad net name by stripping leading hierarchical root slashes
 * (e.g. `"/U3D-"` -> `"U3D-"`, `"/+5V"` -> `"+5V"`).
 */
export function normalizeNetName(name: string | null | undefined): string {
    if (!name) return '';
    return name.replace(/^\/+/, '').trim();
}

export function netNamesMatch(a: string | null | undefined, b: string | null | undefined): boolean {
    if (!a || !b) return false;
    if (a === b) return true;
    const na = normalizeNetName(a);
    const nb = normalizeNetName(b);
    if (!na || !nb) return false;
    return na === nb || na.toUpperCase() === nb.toUpperCase();
}

export function distanceToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq === 0) return Math.hypot(px - x1, py - y1);
    let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
    t = Math.max(0, Math.min(1, t));
    const projX = x1 + t * dx;
    const projY = y1 + t * dy;
    return Math.hypot(px - projX, py - projY);
}

export interface SchematicWireSegment {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    clusterId?: number;
}

export interface SchematicWireCluster {
    id: number;
    segments: SchematicWireSegment[];
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    netName?: string;
    pinKeys?: string[];
}

export interface SymbolVectorTransform {
    deg: number;
    cx: number;
    cy: number;
}

export interface SymbolVectorRect {
    x: number;
    y: number;
    w: number;
    h: number;
    transform: SymbolVectorTransform | null;
    filled?: boolean;
}

export interface SymbolVectorLine {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    transform: SymbolVectorTransform | null;
}

export interface SymbolVectorCircle {
    cx: number;
    cy: number;
    r: number;
    transform: SymbolVectorTransform | null;
    filled?: boolean;
}

export interface SymbolVectorPath {
    d: string;
    transform: SymbolVectorTransform | null;
    filled?: boolean;
}

export interface SchSymbolPropertyField {
    key: string;
    text: string;
    x: number;
    y: number;
    angle: number;
    hidden: boolean;
}

export interface SchPinPoint {
    ref: string;
    pin: string;
    pinName: string;
    pinType: string;
    x: number;
    y: number;
    innerX?: number;
    innerY?: number;
}

export interface SchematicSymbolPrimitives {
    reference: string;
    value?: string;
    libId?: string;
    atX?: number;
    atY?: number;
    angle?: number;
    mirror?: string | null;
    isPower?: boolean;
    rects: SymbolVectorRect[];
    lines: SymbolVectorLine[];
    circles: SymbolVectorCircle[];
    paths: SymbolVectorPath[];
    textPaths: SymbolVectorPath[];
    pins?: SchPinPoint[];
    properties?: SchSymbolPropertyField[];
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    cx: number;
    cy: number;
    width: number;
    height: number;
}

export interface ResolvedSchSymbolMeta {
    reference: string;
    value: string;
    footprint: string;
    libId: string;
    atX?: number;
    atY?: number;
    angle?: number;
    mirror?: string | null;
    cx: number;
    cy: number;
    width: number;
    height: number;
    pins: SchPinPoint[];
}

export interface SchLabelPrimitives {
    rects: SymbolVectorRect[];
    lines: SymbolVectorLine[];
    paths: SymbolVectorPath[];
    textPaths: SymbolVectorPath[];
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
}

export interface SchLabelAnchor {
    kind: string;
    name: string;
    x: number;
    y: number;
    angle?: number;
    shape?: string;
    justify?: 'left' | 'right' | 'center';
    fontSize?: number;
    primitives?: SchLabelPrimitives;
}

export interface SchGraphicRect {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
}

export interface SchGraphicText {
    text: string;
    x: number;
    y: number;
    angle: number;
    size: number;
}

export interface KicadSheetGraphResult {
    symbolPrimitives: Map<string, SchematicSymbolPrimitives[]>;
    placedSymbols: Map<string, ResolvedSchSymbolMeta[]>;
    powerPrimitives?: SchematicSymbolPrimitives[];
    segments: SchematicWireSegment[];
    clusters: SchematicWireCluster[];
    netToPinPoints: Map<string, SchPinPoint[]>;
    fallbackNetlist: EcadNetlistData;
    junctions?: Array<{ x: number; y: number }>;
    noConnects?: Array<{ x: number; y: number }>;
    labels?: SchLabelAnchor[];
    compPins?: SchPinPoint[];
    powerPins?: Array<{ name: string; x: number; y: number; ref?: string }>;
    graphicRects?: SchGraphicRect[];
    graphicTexts?: SchGraphicText[];
}

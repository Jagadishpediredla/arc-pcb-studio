import * as THREE from 'three';

export type SimDomainTab = 'power' | 'signals';

export type SimSignalRole = 'all' | 'comm' | 'digital' | 'analog' | 'connector';

export type SimOverlayMode =
    | 'thermal'
    | 'ir_drop'
    | 'current_density'
    | 'flow'
    | 'sig_buses'
    | 'sig_impedance'
    | 'sig_crosstalk';

export const ALL_POWER_RAILS_KEY = '__ALL_POWER__';
export const ALL_SIGNAL_NETS_KEY = '__ALL_SIGNALS__';

export interface RailOverrideInput {
    net: string;
    totalLoadA?: number;
    sourceRef?: string;
}

export interface SimBounds {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
}

export interface SimViaHotspot {
    at: [number, number];
    fromLayer: string;
    toLayer: string;
    drillMm: number;
    currentA: number;
    jAMm2: number;
    capacityA: number;
    overCapacity: boolean;
}

export interface SimLoadPoint {
    refdes: string;
    currentA: number;
    vMean: number | null;
    dropMv: number | null;
    at: [number, number] | null;
    connected: boolean;
}

export interface SimLayerFieldGrid {
    layerName: string;
    x0: number;
    y0: number;
    cellMm: number;
    nx: number;
    ny: number;
    dropMvMax: number;
    jMax: number;
    dropNorm: number[];
    jNorm: number[];
}

export interface SimFlowSegment {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    layerName: string;
    widthMm: number;
    currentNorm: number;
}

export interface SimRailSummary {
    net: string;
    voltage: number;
    ground: boolean;
    totalLoadA: number;
    sourceRefs: string[];
    maxDropMv: number;
    maxDropMvHot: number | null;
    vMin: number | null;
    maxJAmm2: number;
    maxJAt: [number, number] | null;
    powerLossW: number;
    copperTMaxC: number | null;
    topVias: SimViaHotspot[];
    loads: SimLoadPoint[];
    layerFields: SimLayerFieldGrid[];
    flowSegments: SimFlowSegment[];
}

export interface SimHotSpot {
    tC: number;
    layer: string;
    at: [number, number];
    near: string | null;
}

export interface SimPartThermal {
    refdes: string;
    value: string;
    side: string;
    at: [number, number] | null;
    heatW: number;
    tBoardC: number;
    tjC: number;
    tjMaxC: number;
    marginK: number;
    status: string;
}

export interface SimThermalGrid {
    x0: number;
    y0: number;
    cellMm: number;
    nx: number;
    ny: number;
    tMinC: number;
    tMaxC: number;
    topNorm: number[];
    bottomNorm: number[];
}

export interface SimThermalSummary {
    ambientC: number;
    tMinC: number;
    tMaxC: number;
    tMaxAt: [number, number] | null;
    tMaxLayer: string;
    partsW: number;
    copperW: number;
    hotSpots: SimHotSpot[];
    parts: SimPartThermal[];
    grid: SimThermalGrid | null;
}

export interface PowerThermalSimResult {
    boardBounds: SimBounds;
    stackupLayers: string[];
    sourceMode: string;
    ambientC: number;
    airflowMS: number;
    rails: SimRailSummary[];
    thermal: SimThermalSummary;
    signals?: SimSignalNetSummary[];
    diffPairs?: SimDiffPairSummary[];
    crosstalkPairs?: SimCrosstalkPair[];
    warnings: string[];
}

export interface SimSignalSegment {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    layerName: string;
    widthMm: number;
}

export interface SimSignalNetSummary {
    net: string;
    role: 'comm' | 'digital' | 'analog' | 'connector' | string;
    protocol: string;
    touchesConnector: boolean;
    hasRefPlane: boolean;
    lengthMm: number;
    viaCount: number;
    minWidthMm: number;
    avgWidthMm: number;
    z0Ohm: number | null;
    rDcOhm: number;
    delayPs: number;
    layers: string[];
    refs: string[];
    driverRefs: string[];
    checks: string[];
    segments: SimSignalSegment[];
}

export interface SimDiffPairSummary {
    baseName: string;
    posNet: string;
    negNet: string;
    protocol: string;
    lengthPosMm: number;
    lengthNegMm: number;
    skewMm: number;
    skewPs: number;
    zDiffOhm: number | null;
}

export interface SimCrosstalkPair {
    netA: string;
    netB: string;
    layer: string;
    minGapMm: number;
    parallelMm: number;
    couplingPct: number;
    severity: 'high' | 'warn' | 'ok' | string;
    at: [number, number];
}

export function sampleColormapRgb(
    t: number,
    palette: 'thermal' | 'ir_drop' | 'current_density'
): [number, number, number] {
    const k = t <= 0 ? 0 : t >= 1 ? 1 : t;
    const stops: ReadonlyArray<[number, number, number, number]> =
        palette === 'thermal'
            ? [
                  [0.0, 14, 24, 62],
                  [0.25, 91, 33, 182],
                  [0.52, 220, 38, 38],
                  [0.78, 245, 158, 11],
                  [1.0, 254, 243, 160],
              ]
            : palette === 'ir_drop'
              ? [
                    [0.0, 16, 185, 129],
                    [0.35, 6, 182, 212],
                    [0.68, 245, 158, 11],
                    [1.0, 239, 68, 68],
                ]
              : [
                    [0.0, 37, 99, 235],
                    [0.38, 6, 182, 212],
                    [0.72, 245, 158, 11],
                    [1.0, 244, 63, 94],
                ];

    for (let i = 0; i < stops.length - 1; i++) {
        const a = stops[i]!;
        const b = stops[i + 1]!;
        if (k <= b[0]) {
            const u = (k - a[0]) / Math.max(b[0] - a[0], 1e-6);
            return [
                Math.round(a[1] + (b[1] - a[1]) * u),
                Math.round(a[2] + (b[2] - a[2]) * u),
                Math.round(a[3] + (b[3] - a[3]) * u),
            ];
        }
    }
    const last = stops[stops.length - 1]!;
    return [last[1], last[2], last[3]];
}

export function buildFieldDataTexture(
    normValues: readonly number[],
    nx: number,
    ny: number,
    palette: 'thermal' | 'ir_drop' | 'current_density',
    baseAlpha = 212
): THREE.DataTexture {
    const rgba = new Uint8Array(Math.max(1, nx * ny * 4));
    for (let i = 0; i < nx * ny; i++) {
        const raw = normValues[i] ?? 0;
        const off = i * 4;
        if (raw <= 0) {
            rgba[off] = 0;
            rgba[off + 1] = 0;
            rgba[off + 2] = 0;
            rgba[off + 3] = 0;
            continue;
        }
        const t = (raw - 1) / 254;
        const [r, g, b] = sampleColormapRgb(t, palette);
        rgba[off] = r;
        rgba[off + 1] = g;
        rgba[off + 2] = b;
        rgba[off + 3] = palette === 'thermal' ? Math.round(118 + t * 108) : baseAlpha;
    }
    const tex = new THREE.DataTexture(rgba, nx, ny, THREE.RGBAFormat, THREE.UnsignedByteType);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;
    return tex;
}

import * as THREE from 'three';
import type { PcbFootprintMeta } from '../../stores/ecad/ecadTypes';
import { normalizeNetName } from './ecadSchTypes';
import type { PcbBoardToWorldTransform } from './pcb3dChoreography';
import type { Pcb3dNetCopperIndex } from './pcb3dNetCopperTrace';
import { boardMmToWorld } from './pcb3dPlacementEngine';
import {
    canPlaceBadge,
    computeContinuousSegmentOffsets,
    createEndpointRingMesh,
    createHotspotBadgeSprite,
    findNearestFootprintRef,
    orientAndAccumulateSegments,
    resolveLayerWorldY,
} from './pcb3dPowerThermalHelpers';
import type { PowerThermalSimResult, SimFlowSegment } from './pcb3dPowerThermalTypes';

const SIGNAL_VERTEX_SHADER = /* glsl */ `
attribute float aAlong;
attribute float aAcross;
attribute float aPulse;
attribute float aAlpha;
attribute vec3 aColor;
varying float vAlong;
varying float vAcross;
varying float vPulse;
varying float vAlpha;
varying vec3 vColor;

void main() {
    vAlong = aAlong;
    vAcross = aAcross;
    vPulse = aPulse;
    vAlpha = aAlpha;
    vColor = aColor;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const SIGNAL_FRAGMENT_SHADER = /* glsl */ `
uniform float uTime;
uniform float uBaseTrack;
varying float vAlong;
varying float vAcross;
varying float vPulse;
varying float vAlpha;
varying vec3 vColor;

void main() {
    float edgeFade = 1.0 - smoothstep(0.30, 0.5, abs(vAcross));
    float intensity = 0.92;
    vec3 col = vColor;
    if (vPulse > 0.01) {
        float periodMm = 16.0;
        float speedMmS = 3.6 + vPulse * 1.1;
        float phase = fract((vAlong - uTime * speedMmS) / periodMm);
        float tail = pow(smoothstep(0.02, 0.34, phase), 2.1) * (1.0 - smoothstep(0.34, 0.40, phase));
        float head = smoothstep(0.30, 0.36, phase) * (1.0 - smoothstep(0.36, 0.40, phase))
            * (1.0 - smoothstep(0.0, 0.42, abs(vAcross)));
        intensity = uBaseTrack + tail * 0.72 * vPulse + head * 0.98 * vPulse;
        col = mix(vColor, vec3(1.0, 1.0, 1.0), clamp(tail * 0.38 + head * 0.92, 0.0, 1.0) * vPulse);
    }
    float alpha = clamp(edgeFade * vAlpha * intensity, 0.0, 0.98);
    if (alpha < 0.025) discard;
    gl_FragColor = vec4(col, alpha);
}
`;

const FLOW_VERTEX_SHADER = /* glsl */ `
attribute float aAlong;
attribute float aAcross;
attribute float aStrength;
varying float vAlong;
varying float vAcross;
varying float vStrength;

void main() {
    vAlong = aAlong;
    vAcross = aAcross;
    vStrength = aStrength;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const FLOW_FRAGMENT_SHADER = /* glsl */ `
uniform float uTime;
varying float vAlong;
varying float vAcross;
varying float vStrength;

void main() {
    float edgeFade = 1.0 - smoothstep(0.28, 0.5, abs(vAcross));
    float periodMm = 15.0;
    float speedMmS = 3.5 + vStrength * 1.9;
    float phase = fract((vAlong - uTime * speedMmS) / periodMm);
    float tail = pow(smoothstep(0.02, 0.34, phase), 2.1) * (1.0 - smoothstep(0.34, 0.40, phase));
    float head = smoothstep(0.30, 0.36, phase) * (1.0 - smoothstep(0.36, 0.40, phase))
        * (1.0 - smoothstep(0.0, 0.42, abs(vAcross)));
    float baseTrack = 0.55 + vStrength * 0.22;
    float intensity = baseTrack + tail * 0.58 + head * 0.92;
    vec3 lowCol = vec3(0.05, 0.78, 0.96);
    vec3 midCol = vec3(0.98, 0.68, 0.08);
    vec3 highCol = vec3(0.99, 0.27, 0.32);
    vec3 baseCol = mix(lowCol, midCol, smoothstep(0.15, 0.65, vStrength));
    baseCol = mix(baseCol, highCol, smoothstep(0.65, 1.0, vStrength));
    vec3 glowCol = mix(baseCol, vec3(1.0, 0.99, 0.94), clamp(tail * 0.36 + head * 0.90, 0.0, 1.0));
    float alpha = clamp(edgeFade * intensity, 0.0, 0.98);
    if (alpha < 0.03) discard;
    gl_FragColor = vec4(glowCol, alpha);
}
`;

export interface SignalRibbonEntry {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    layerName: string;
    widthMm: number;
    dStart: number;
    dEnd?: number;
    rgb: [number, number, number];
    pulse: number;
    alpha: number;
}

export function roleRgb(role: string): [number, number, number] {
    switch (role) {
        case 'comm':
            return [0.06, 0.80, 0.94];
        case 'analog':
            return [0.98, 0.68, 0.08];
        case 'connector':
            return [0.10, 0.84, 0.58];
        default:
            return [0.72, 0.42, 0.99];
    }
}

function writeRibbonQuad(
    positions: Float32Array,
    along: Float32Array,
    across: Float32Array,
    vBase: number,
    x1: number,
    z1: number,
    x2: number,
    z2: number,
    nx: number,
    nz: number,
    halfW: number,
    y: number,
    d0: number,
    d1: number
): void {
    const b = vBase * 3;
    positions.set(
        [
            x1 + nx * halfW, y, z1 + nz * halfW,
            x1 - nx * halfW, y, z1 - nz * halfW,
            x2 - nx * halfW, y, z2 - nz * halfW,
            x2 + nx * halfW, y, z2 + nz * halfW,
        ],
        b
    );
    along[vBase] = d0;
    along[vBase + 1] = d0;
    along[vBase + 2] = d1;
    along[vBase + 3] = d1;
    across[vBase] = 0.5;
    across[vBase + 1] = -0.5;
    across[vBase + 2] = -0.5;
    across[vBase + 3] = 0.5;
}

export function buildSignalRibbonsMesh(
    ribbons: readonly SignalRibbonEntry[],
    stackupLayers: readonly string[],
    b2w: PcbBoardToWorldTransform,
    surfaceLift: number,
    options?: { pulseOnly?: boolean }
): { mesh: THREE.Mesh; material: THREE.ShaderMaterial } | null {
    if (ribbons.length === 0) return null;
    const absScale = Math.max(Math.abs(b2w.scaleX), Math.abs(b2w.scaleZ), 1e-4);
    const vertCount = ribbons.length * 4;
    const positions = new Float32Array(vertCount * 3);
    const along = new Float32Array(vertCount);
    const across = new Float32Array(vertCount);
    const pulse = new Float32Array(vertCount);
    const alphaAttr = new Float32Array(vertCount);
    const colors = new Float32Array(vertCount * 3);
    const indices: number[] = [];

    let vBase = 0;
    for (const seg of ribbons) {
        const w1 = boardMmToWorld(seg.x1, seg.y1, b2w);
        const w2 = boardMmToWorld(seg.x2, seg.y2, b2w);
        const dx = w2.worldX - w1.worldX;
        const dz = w2.worldZ - w1.worldZ;
        const worldLen = Math.hypot(dx, dz);
        if (worldLen < 1e-6) continue;
        const lenMm = Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1);
        const d0 = seg.dStart;
        const d1 = seg.dEnd ?? d0 + lenMm;
        const nx = -dz / worldLen;
        const nz = dx / worldLen;
        const widthMul = options?.pulseOnly ? 0.60 : seg.pulse > 0.01 ? 0.80 : 0.56;
        const halfW = Math.max(seg.widthMm, 0.20) * widthMul * absScale;
        const y = resolveLayerWorldY(seg.layerName, stackupLayers, b2w, surfaceLift * 1.6);

        writeRibbonQuad(positions, along, across, vBase, w1.worldX, w1.worldZ, w2.worldX, w2.worldZ, nx, nz, halfW, y, d0, d1);

        for (let k = 0; k < 4; k++) {
            const vi = vBase + k;
            pulse[vi] = seg.pulse;
            alphaAttr[vi] = seg.alpha;
            const cOff = vi * 3;
            colors[cOff] = seg.rgb[0];
            colors[cOff + 1] = seg.rgb[1];
            colors[cOff + 2] = seg.rgb[2];
        }

        indices.push(vBase, vBase + 1, vBase + 2, vBase, vBase + 2, vBase + 3);
        vBase += 4;
    }

    if (indices.length === 0) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions.subarray(0, vBase * 3), 3));
    geo.setAttribute('aAlong', new THREE.BufferAttribute(along.subarray(0, vBase), 1));
    geo.setAttribute('aAcross', new THREE.BufferAttribute(across.subarray(0, vBase), 1));
    geo.setAttribute('aPulse', new THREE.BufferAttribute(pulse.subarray(0, vBase), 1));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(alphaAttr.subarray(0, vBase), 1));
    geo.setAttribute('aColor', new THREE.BufferAttribute(colors.subarray(0, vBase * 3), 3));
    geo.setIndex(indices);

    const material = new THREE.ShaderMaterial({
        vertexShader: SIGNAL_VERTEX_SHADER,
        fragmentShader: SIGNAL_FRAGMENT_SHADER,
        uniforms: {
            uTime: { value: 0 },
            uBaseTrack: { value: options?.pulseOnly ? 0.0 : 0.72 },
        },
        transparent: true,
        depthTest: false,
        depthWrite: false,
        side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geo, material);
    mesh.name = 'pcb3d_signal_ribbons';
    mesh.renderOrder = 44;
    mesh.raycast = () => {};
    return { mesh, material };
}

export function buildFlowRibbonsMesh(
    segments: readonly SimFlowSegment[],
    stackupLayers: readonly string[],
    b2w: PcbBoardToWorldTransform,
    surfaceLift: number
): { mesh: THREE.Mesh; material: THREE.ShaderMaterial } | null {
    if (segments.length === 0) return null;
    const absScale = Math.max(Math.abs(b2w.scaleX), Math.abs(b2w.scaleZ), 1e-4);
    const offsets = computeContinuousSegmentOffsets(segments);
    const vertCount = segments.length * 4;
    const positions = new Float32Array(vertCount * 3);
    const along = new Float32Array(vertCount);
    const across = new Float32Array(vertCount);
    const strength = new Float32Array(vertCount);
    const indices: number[] = [];

    let vBase = 0;
    for (let i = 0; i < segments.length; i++) {
        const seg = segments[i]!;
        const w1 = boardMmToWorld(seg.x1, seg.y1, b2w);
        const w2 = boardMmToWorld(seg.x2, seg.y2, b2w);
        const dx = w2.worldX - w1.worldX;
        const dz = w2.worldZ - w1.worldZ;
        const worldLen = Math.hypot(dx, dz);
        if (worldLen < 1e-6) continue;
        const lenMm = Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1);
        const d0 = offsets[i] ?? 0;
        const d1 = d0 + lenMm;
        const nx = -dz / worldLen;
        const nz = dx / worldLen;
        const halfW = Math.max(seg.widthMm, 0.24) * 0.74 * absScale;
        const y = resolveLayerWorldY(seg.layerName, stackupLayers, b2w, surfaceLift * 1.45);

        writeRibbonQuad(positions, along, across, vBase, w1.worldX, w1.worldZ, w2.worldX, w2.worldZ, nx, nz, halfW, y, d0, d1);

        const s = seg.currentNorm;
        strength[vBase] = s;
        strength[vBase + 1] = s;
        strength[vBase + 2] = s;
        strength[vBase + 3] = s;

        indices.push(vBase, vBase + 1, vBase + 2, vBase, vBase + 2, vBase + 3);
        vBase += 4;
    }

    if (indices.length === 0) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions.subarray(0, vBase * 3), 3));
    geo.setAttribute('aAlong', new THREE.BufferAttribute(along.subarray(0, vBase), 1));
    geo.setAttribute('aAcross', new THREE.BufferAttribute(across.subarray(0, vBase), 1));
    geo.setAttribute('aStrength', new THREE.BufferAttribute(strength.subarray(0, vBase), 1));
    geo.setIndex(indices);

    const material = new THREE.ShaderMaterial({
        vertexShader: FLOW_VERTEX_SHADER,
        fragmentShader: FLOW_FRAGMENT_SHADER,
        uniforms: { uTime: { value: 0 } },
        transparent: true,
        depthTest: false,
        depthWrite: false,
        side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geo, material);
    mesh.name = 'pcb3d_power_flow_ribbons';
    mesh.renderOrder = 40;
    mesh.raycast = () => {};
    return { mesh, material };
}

export function addFromToMarkers(params: {
    group: THREE.Group;
    disposables: Array<{ dispose: () => void }>;
    startPt: [number, number] | null;
    endPt: [number, number] | null;
    fromLabel: string;
    toLabel: string;
    boardToWorld: PcbBoardToWorldTransform;
    surfaceLift: number;
    absScale: number;
    placedBadges?: Array<[number, number]>;
}): void {
    const { group, disposables, startPt, endPt, fromLabel, toLabel, boardToWorld, surfaceLift, absScale, placedBadges } = params;
    const badgeScale = Math.max(absScale * 2.5, 0.0026);

    if (startPt) {
        const ring = createEndpointRingMesh(startPt[0], startPt[1], boardToWorld, surfaceLift, absScale, 0x10b981);
        group.add(ring.mesh);
        disposables.push(ring.geo, ring.mat);
        if (!placedBadges || canPlaceBadge(startPt, placedBadges, 7.0)) {
            const badge = createHotspotBadgeSprite(fromLabel, '#10B981', badgeScale);
            if (badge) {
                const w = boardMmToWorld(startPt[0], startPt[1], boardToWorld);
                badge.sprite.position.set(w.worldX, boardToWorld.topY + surfaceLift * 3 + absScale * 1.6, w.worldZ);
                group.add(badge.sprite);
                disposables.push(badge.tex, badge.mat);
            }
        }
    }
    if (endPt && (!startPt || Math.hypot(endPt[0] - startPt[0], endPt[1] - startPt[1]) > 1.8)) {
        const ring = createEndpointRingMesh(endPt[0], endPt[1], boardToWorld, surfaceLift, absScale, 0x38bdf8);
        group.add(ring.mesh);
        disposables.push(ring.geo, ring.mat);
        if (!placedBadges || canPlaceBadge(endPt, placedBadges, 7.0)) {
            const badge = createHotspotBadgeSprite(toLabel, '#38BDF8', badgeScale);
            if (badge) {
                const w = boardMmToWorld(endPt[0], endPt[1], boardToWorld);
                badge.sprite.position.set(w.worldX, boardToWorld.topY + surfaceLift * 3 + absScale * 1.4, w.worldZ);
                group.add(badge.sprite);
                disposables.push(badge.tex, badge.mat);
            }
        }
    }
}

export function renderSelectedNetFlowOverlay(params: {
    group: THREE.Group;
    disposables: Array<{ dispose: () => void }>;
    flowMaterials: THREE.ShaderMaterial[];
    selectedNet: string;
    copperIndex: Pcb3dNetCopperIndex | null;
    result: PowerThermalSimResult | null;
    stackupLayers: readonly string[];
    footprints?: readonly PcbFootprintMeta[];
    boardToWorld: PcbBoardToWorldTransform;
    surfaceLift: number;
    absScale: number;
}): boolean {
    const { group, disposables, flowMaterials, selectedNet, copperIndex, result, stackupLayers, footprints, boardToWorld, surfaceLift, absScale } = params;

    const targetKey = normalizeNetName(selectedNet).toUpperCase();
    if (!targetKey) return false;

    const matchedSig = result?.signals?.find((s) => normalizeNetName(s.net).toUpperCase() === targetKey);
    const matchedRail = result?.rails?.find((r) => normalizeNetName(r.net).toUpperCase() === targetKey);

    let orientedSegs: Array<{
        x1: number;
        y1: number;
        x2: number;
        y2: number;
        layerName: string;
        widthMm: number;
        dStart: number;
        dEnd: number;
    }> = [];
    let startPt: [number, number] | null = null;
    let endPt: [number, number] | null = null;
    let fromRef = '';
    let toRef = '';

    if (matchedRail && matchedRail.flowSegments.length > 0) {
        const offsets = computeContinuousSegmentOffsets(matchedRail.flowSegments);
        orientedSegs = matchedRail.flowSegments.map((s, i) => {
            const len = Math.hypot(s.x2 - s.x1, s.y2 - s.y1);
            const d0 = offsets[i] ?? 0;
            return { ...s, dStart: d0, dEnd: d0 + len };
        });
        const first = orientedSegs[0]!;
        const last = orientedSegs.reduce((a, b) => (b.dEnd > a.dEnd ? b : a), first);
        startPt = [first.x1, first.y1];
        endPt = matchedRail.loads.find((l) => l.at)?.at ?? [last.x2, last.y2];
        const railRefs = [...matchedRail.sourceRefs, ...matchedRail.loads.map((l) => l.refdes)];
        fromRef = findNearestFootprintRef(startPt, railRefs, footprints) || matchedRail.sourceRefs[0] || matchedRail.net;
        toRef = findNearestFootprintRef(endPt, railRefs, footprints, fromRef) || matchedRail.loads[0]?.refdes || 'LOAD';
    } else {
        const rawSegs =
            matchedSig && matchedSig.segments.length > 0
                ? matchedSig.segments
                : (copperIndex?.primitives.segments ?? [])
                      .filter((s) => normalizeNetName(s.netName).toUpperCase() === targetKey)
                      .map((s) => ({
                          x1: s.x1,
                          y1: s.y1,
                          x2: s.x2,
                          y2: s.y2,
                          layerName: s.layer,
                          widthMm: s.width,
                      }));
        if (rawSegs.length === 0) return false;

        const refs = matchedSig?.refs?.length
            ? matchedSig.refs
            : Array.from(copperIndex?.netToRefs.get(targetKey) ?? []);
        const drivers = matchedSig?.driverRefs?.length
            ? matchedSig.driverRefs
            : refs.filter((r) => /^[UY]/i.test(r));
        const anchorRef = drivers[0] || refs[0] || '';
        const fpFrom = footprints?.find((f) => f.reference.toUpperCase() === anchorRef.toUpperCase());
        const anchor: [number, number] | null = fpFrom ? [fpFrom.x, fpFrom.y] : null;
        const chained = orientAndAccumulateSegments(rawSegs, anchor);
        orientedSegs = chained.segments;
        startPt = chained.startPt;
        endPt = chained.endPt;

        fromRef = findNearestFootprintRef(startPt, refs, footprints) || anchorRef;
        const targets = refs.filter((r) => r.toUpperCase() !== fromRef.toUpperCase());
        toRef = findNearestFootprintRef(endPt, refs, footprints, fromRef) || targets[0] || '';
    }

    // Pulse-only white-cyan comets so they glide cleanly over Pcb3DViewer's existing highlighted copper
    // without painting a second conflicting base color underneath!
    const ribbons: SignalRibbonEntry[] = orientedSegs.map((s) => ({
        ...s,
        rgb: [0.86, 0.98, 1.0],
        pulse: 1.0,
        alpha: 0.98,
    }));
    const meshRes = buildSignalRibbonsMesh(ribbons, stackupLayers, boardToWorld, surfaceLift, {
        pulseOnly: true,
    });
    if (!meshRes) return false;
    group.add(meshRes.mesh);
    flowMaterials.push(meshRes.material);
    disposables.push(meshRes.mesh.geometry, meshRes.material);

    addFromToMarkers({
        group,
        disposables,
        startPt,
        endPt,
        fromLabel: fromRef ? `FROM ${fromRef}` : `START`,
        toLabel: toRef ? `TO ${toRef}` : `END`,
        boardToWorld,
        surfaceLift,
        absScale,
        placedBadges: [],
    });
    return true;
}

import * as THREE from 'three';
import type { PcbBoardToWorldTransform } from './pcb3dChoreography';
import { boardMmToWorld } from './pcb3dPlacementEngine';
import {
    ALL_SIGNAL_NETS_KEY,
    sampleColormapRgb,
    type PowerThermalSimResult,
    type SimSignalNetSummary,
    type SimSignalRole,
} from './pcb3dPowerThermalTypes';
import {
    createHotspotBadgeSprite,
    resolveLayerWorldY,
} from './pcb3dPowerThermalOverlay';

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
varying float vAlong;
varying float vAcross;
varying float vPulse;
varying float vAlpha;
varying vec3 vColor;

void main() {
    float edgeFade = 1.0 - smoothstep(0.28, 0.5, abs(vAcross));
    float intensity = 0.78;
    vec3 col = vColor;
    if (vPulse > 0.01) {
        float phase = fract(vAlong * 0.35 - uTime * (2.2 + vPulse * 1.4));
        float pulse = smoothstep(0.0, 0.14, phase) * (1.0 - smoothstep(0.26, 0.62, phase));
        intensity = 0.52 + pulse * 0.75 * vPulse;
        col = mix(vColor, vec3(0.98, 0.99, 1.0), pulse * 0.58 * vPulse);
    }
    float alpha = clamp(edgeFade * vAlpha * intensity, 0.0, 0.96);
    if (alpha < 0.025) discard;
    gl_FragColor = vec4(col, alpha);
}
`;

function roleRgb(role: string): [number, number, number] {
    switch (role) {
        case 'comm':
            return [0.02, 0.71, 0.83];
        case 'analog':
            return [0.96, 0.62, 0.04];
        case 'connector':
            return [0.06, 0.73, 0.51];
        default:
            return [0.66, 0.33, 0.97];
    }
}

interface RibbonEntry {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    layerName: string;
    widthMm: number;
    rgb: [number, number, number];
    pulse: number;
    alpha: number;
}

function buildSignalRibbonsMesh(
    ribbons: readonly RibbonEntry[],
    stackupLayers: readonly string[],
    b2w: PcbBoardToWorldTransform,
    surfaceLift: number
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
        const nx = -dz / worldLen;
        const nz = dx / worldLen;
        const halfW = Math.max(seg.widthMm, 0.18) * 0.65 * absScale;
        const y = resolveLayerWorldY(seg.layerName, stackupLayers, b2w, surfaceLift * 1.4);

        const base = vBase * 3;
        positions[base] = w1.worldX + nx * halfW;
        positions[base + 1] = y;
        positions[base + 2] = w1.worldZ + nz * halfW;
        positions[base + 3] = w1.worldX - nx * halfW;
        positions[base + 4] = y;
        positions[base + 5] = w1.worldZ - nz * halfW;
        positions[base + 6] = w2.worldX - nx * halfW;
        positions[base + 7] = y;
        positions[base + 8] = w2.worldZ - nz * halfW;
        positions[base + 9] = w2.worldX + nx * halfW;
        positions[base + 10] = y;
        positions[base + 11] = w2.worldZ + nz * halfW;

        along[vBase] = 0;
        along[vBase + 1] = 0;
        along[vBase + 2] = lenMm;
        along[vBase + 3] = lenMm;
        across[vBase] = 0.5;
        across[vBase + 1] = -0.5;
        across[vBase + 2] = -0.5;
        across[vBase + 3] = 0.5;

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
        uniforms: { uTime: { value: 0 } },
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -3,
        polygonOffsetUnits: -3,
    });
    const mesh = new THREE.Mesh(geo, material);
    mesh.name = 'pcb3d_signal_ribbons';
    mesh.renderOrder = 39;
    mesh.raycast = () => {};
    return { mesh, material };
}

function sigMidpoint(s: SimSignalNetSummary): [number, number] | null {
    if (s.segments.length === 0) return null;
    const mid = s.segments[Math.floor(s.segments.length / 2)]!;
    return [(mid.x1 + mid.x2) * 0.5, (mid.y1 + mid.y2) * 0.5];
}

export function renderSignalOverlay(params: {
    group: THREE.Group;
    disposables: Array<{ dispose: () => void }>;
    flowMaterials: THREE.ShaderMaterial[];
    result: PowerThermalSimResult;
    mode: 'sig_buses' | 'sig_impedance' | 'sig_crosstalk';
    signalFilter: SimSignalRole;
    selectedSignalNet: string | null;
    boardToWorld: PcbBoardToWorldTransform;
    surfaceLift: number;
    absScale: number;
}): boolean {
    const {
        group,
        disposables,
        flowMaterials,
        result,
        mode,
        signalFilter,
        selectedSignalNet,
        boardToWorld,
        surfaceLift,
        absScale,
    } = params;

    const allSignals = result.signals ?? [];
    if (allSignals.length === 0) return false;

    const filtered =
        signalFilter === 'all' ? allSignals : allSignals.filter((s) => s.role === signalFilter);
    const activeSignals = filtered.length > 0 ? filtered : allSignals;
    const singleNet =
        selectedSignalNet && selectedSignalNet !== ALL_SIGNAL_NETS_KEY
            ? activeSignals.find((s) => s.net === selectedSignalNet)?.net ?? null
            : null;

    const ribbons: RibbonEntry[] = [];
    let animated = false;

    if (mode === 'sig_buses') {
        for (const s of activeSignals) {
            const isSel = !singleNet || s.net === singleNet;
            const rgb = roleRgb(s.role);
            const pulse = isSel && (s.role === 'comm' || s.role === 'connector' || s.net === singleNet) ? 1.0 : 0.0;
            if (pulse > 0) animated = true;
            const alpha = isSel ? 0.94 : 0.2;
            for (const seg of s.segments) {
                ribbons.push({ ...seg, rgb, pulse, alpha });
            }
        }
        const badged = singleNet
            ? activeSignals.filter((s) => s.net === singleNet)
            : activeSignals.filter((s) => s.checks.length > 0 || s.role === 'comm').slice(0, 3);
        for (const s of badged) {
            const pt = sigMidpoint(s);
            if (!pt) continue;
            const w = boardMmToWorld(pt[0], pt[1], boardToWorld);
            const colHex =
                s.checks.length > 0
                    ? '#F59E0B'
                    : s.role === 'comm'
                      ? '#06B6D4'
                      : s.role === 'connector'
                        ? '#10B981'
                        : '#A855F7';
            const badge = createHotspotBadgeSprite(
                `${s.net} ${s.lengthMm.toFixed(1)}mm`,
                colHex,
                Math.max(absScale * 3.4, 0.0036)
            );
            if (badge) {
                badge.sprite.position.set(w.worldX, boardToWorld.topY + surfaceLift * 3 + absScale * 2.2, w.worldZ);
                group.add(badge.sprite);
                disposables.push(badge.tex, badge.mat);
            }
        }
    } else if (mode === 'sig_impedance') {
        const zVals = activeSignals.map((s) => s.z0Ohm).filter((v): v is number => v !== null);
        const zMin = zVals.length > 0 ? Math.min(...zVals) : 40;
        const zMax = zVals.length > 0 ? Math.max(...zVals, zMin + 15) : 100;
        for (const s of activeSignals) {
            const isSel = !singleNet || s.net === singleNet;
            const t = s.z0Ohm !== null ? (s.z0Ohm - zMin) / Math.max(zMax - zMin, 1) : 0.4;
            const [r, g, b] = sampleColormapRgb(t, 'current_density');
            const rgb: [number, number, number] = [r / 255, g / 255, b / 255];
            const alpha = isSel ? 0.94 : 0.22;
            const pulse = s.net === singleNet ? 0.85 : 0.0;
            if (pulse > 0) animated = true;
            for (const seg of s.segments) {
                ribbons.push({ ...seg, rgb, pulse, alpha });
            }
        }
        const pairs = result.diffPairs ?? [];
        const focus = singleNet ? activeSignals.find((s) => s.net === singleNet) : null;
        if (focus && focus.z0Ohm !== null) {
            const pt = sigMidpoint(focus);
            if (pt) {
                const w = boardMmToWorld(pt[0], pt[1], boardToWorld);
                const badge = createHotspotBadgeSprite(
                    `${focus.net} ${focus.z0Ohm.toFixed(0)}Ω`,
                    '#38BDF8',
                    Math.max(absScale * 3.4, 0.0036)
                );
                if (badge) {
                    badge.sprite.position.set(w.worldX, boardToWorld.topY + surfaceLift * 3 + absScale * 2.2, w.worldZ);
                    group.add(badge.sprite);
                    disposables.push(badge.tex, badge.mat);
                }
            }
        } else if (pairs.length > 0) {
            for (const dp of pairs.slice(0, 2)) {
                const s = activeSignals.find((x) => x.net === dp.posNet) || activeSignals.find((x) => x.net === dp.negNet);
                const pt = s ? sigMidpoint(s) : null;
                if (!pt) continue;
                const w = boardMmToWorld(pt[0], pt[1], boardToWorld);
                const badge = createHotspotBadgeSprite(
                    `${dp.baseName} Δ${dp.skewMm.toFixed(1)}mm`,
                    dp.skewMm > 1.5 ? '#F59E0B' : '#06B6D4',
                    Math.max(absScale * 3.4, 0.0036)
                );
                if (badge) {
                    badge.sprite.position.set(w.worldX, boardToWorld.topY + surfaceLift * 3 + absScale * 2.2, w.worldZ);
                    group.add(badge.sprite);
                    disposables.push(badge.tex, badge.mat);
                }
            }
        }
    } else {
        const pairs = result.crosstalkPairs ?? [];
        const severityByNet = new Map<string, string>();
        for (const cp of pairs) {
            for (const net of [cp.netA, cp.netB]) {
                const prev = severityByNet.get(net);
                if (cp.severity === 'high' || !prev) severityByNet.set(net, cp.severity);
            }
        }
        for (const s of activeSignals) {
            const sev = severityByNet.get(s.net);
            const isSel = !singleNet || s.net === singleNet;
            const rgb: [number, number, number] =
                sev === 'high'
                    ? [0.94, 0.27, 0.27]
                    : sev === 'warn'
                      ? [0.96, 0.62, 0.04]
                      : sev === 'ok'
                        ? [0.02, 0.71, 0.83]
                        : [0.39, 0.45, 0.55];
            const alpha = sev && isSel ? 0.96 : 0.18;
            const pulse = sev === 'high' && isSel ? 0.95 : sev === 'warn' && isSel ? 0.65 : 0.0;
            if (pulse > 0) animated = true;
            for (const seg of s.segments) {
                ribbons.push({ ...seg, rgb, pulse, alpha });
            }
        }
        for (const cp of pairs.slice(0, 4)) {
            const w = boardMmToWorld(cp.at[0], cp.at[1], boardToWorld);
            const colHex = cp.severity === 'high' ? '#EF4444' : cp.severity === 'warn' ? '#F59E0B' : '#06B6D4';
            const badge = createHotspotBadgeSprite(
                `${cp.netA}↔${cp.netB} ${cp.minGapMm.toFixed(2)}mm`,
                colHex,
                Math.max(absScale * 3.5, 0.0036)
            );
            if (badge) {
                badge.sprite.position.set(w.worldX, boardToWorld.topY + surfaceLift * 3 + absScale * 2.4, w.worldZ);
                group.add(badge.sprite);
                disposables.push(badge.tex, badge.mat);
            }
        }
    }

    const meshRes = buildSignalRibbonsMesh(ribbons, result.stackupLayers, boardToWorld, surfaceLift);
    if (meshRes) {
        group.add(meshRes.mesh);
        flowMaterials.push(meshRes.material);
        disposables.push(meshRes.mesh.geometry, meshRes.material);
    }

    return animated;
}

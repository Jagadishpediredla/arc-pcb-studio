import * as THREE from 'three';
import type { EcadLiveBuildTrace } from '../../stores/ecad/ecadTypes';
import type { PcbBoardToWorldTransform } from './pcb3dChoreography';
import { boardMmToWorld } from './pcb3dPlacementEngine';

const LIVE_TRACE_VERT = /* glsl */ `
attribute float aAlong;
attribute float aTotal;
attribute float aBirth;
attribute float aAcross;
varying float vAlong;
varying float vTotal;
varying float vBirth;
varying float vAcross;

void main() {
    vAlong = aAlong;
    vTotal = aTotal;
    vBirth = aBirth;
    vAcross = aAcross;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const LIVE_TRACE_FRAG = /* glsl */ `
uniform float uNowSec;
uniform float uDuration;
uniform vec3 uColor;
uniform float uOpacity;
varying float vAlong;
varying float vTotal;
varying float vBirth;
varying float vAcross;

void main() {
    float p = clamp((uNowSec - vBirth) / max(uDuration, 0.05), 0.0, 1.0);
    float easeP = 1.0 - pow(1.0 - p, 2.4);
    float frac = vAlong / max(vTotal, 0.001);
    if (frac > easeP + 0.002) discard;

    float edge = 1.0 - smoothstep(0.34, 0.5, abs(vAcross));
    float tipGlow = 0.0;
    if (p < 0.995) {
        float distFromTip = easeP - frac;
        tipGlow = smoothstep(0.20, 0.0, distFromTip) * (1.0 - p * 0.25);
    }
    vec3 col = mix(uColor, vec3(1.0, 1.0, 1.0), clamp(tipGlow * 0.88, 0.0, 1.0));
    float alpha = clamp(edge * (uOpacity + tipGlow * 0.25), 0.0, 1.0);
    if (alpha < 0.02) discard;
    gl_FragColor = vec4(col, alpha);
}
`;

export interface LiveLayerStyle {
    key: string;
    match: (layer: string) => boolean;
    y: number;
    colorHex: number;
    opacity: number;
    order: number;
}

function traceSignature(tr: EcadLiveBuildTrace): string {
    const pts = tr.pts;
    if (!pts || pts.length < 2) return '';
    const p0 = pts[0]!;
    const pN = pts[pts.length - 1]!;
    return `${tr.layer}|${Math.round(p0[0] * 10)},${Math.round(p0[1] * 10)}|${Math.round(pN[0] * 10)},${Math.round(pN[1] * 10)}|${pts.length}`;
}

/**
 * Tracks live routing snapshots and drives 60fps GPU start->end wire-drawing animation
 * with a glowing leading spark tip for newly routed traces while keeping settled traces solid.
 */
export class Pcb3dLiveTraceAnimator {
    private seenBirthSec = new Map<string, number>();
    private materials: THREE.ShaderMaterial[] = [];
    private activeUntilSec = 0;
    private readonly drawDurationSec = 0.34;

    public reset(): void {
        this.seenBirthSec.clear();
        this.materials = [];
        this.activeUntilSec = 0;
    }

    public isActive(nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now()): boolean {
        return this.materials.length > 0 && nowMs * 0.001 <= this.activeUntilSec;
    }

    public tick(nowMs: number): boolean {
        if (this.materials.length === 0) return false;
        const nowSec = nowMs * 0.001;
        for (const mat of this.materials) {
            mat.uniforms.uNowSec.value = nowSec;
        }
        return nowSec <= this.activeUntilSec;
    }

    public buildAnimatedLayerMeshes(params: {
        traces: readonly EcadLiveBuildTrace[];
        transform: PcbBoardToWorldTransform;
        layers: readonly LiveLayerStyle[];
        targetGroup: THREE.Group;
    }): boolean {
        const { traces, transform, layers, targetGroup } = params;
        const nowSec = (typeof performance !== 'undefined' ? performance.now() : Date.now()) * 0.001;
        const absScale = Math.max(Math.abs(transform.scaleX), Math.abs(transform.scaleZ), 1e-4);

        // Assign staggered birth times for newly routed traces; retain birth times for existing traces
        const nextSeen = new Map<string, number>();
        let newIdx = 0;
        for (const tr of traces) {
            const sig = traceSignature(tr);
            if (!sig) continue;
            const prev = this.seenBirthSec.get(sig);
            if (prev !== undefined) {
                nextSeen.set(sig, prev);
            } else {
                // Slight 0..140ms organic cascade across newly arrived traces in this frame
                const stagger = Math.min(newIdx * 0.012, 0.14);
                const birth = nowSec + stagger;
                nextSeen.set(sig, birth);
                this.activeUntilSec = Math.max(this.activeUntilSec, birth + this.drawDurationSec + 0.08);
                newIdx += 1;
            }
        }
        this.seenBirthSec = nextSeen;
        this.materials = [];

        for (const spec of layers) {
            const positions: number[] = [];
            const alongs: number[] = [];
            const totals: number[] = [];
            const births: number[] = [];
            const across: number[] = [];
            const indices: number[] = [];
            let vBase = 0;

            for (const tr of traces) {
                if (!spec.match(tr.layer) || !tr.pts || tr.pts.length < 2) continue;
                const sig = traceSignature(tr);
                const birth = nextSeen.get(sig) ?? (nowSec - 10);
                const halfW = Math.max(0.11, (tr.width || 0.22) * 0.62) * absScale;

                let totalMm = 0;
                const segLens: number[] = [];
                for (let i = 0; i < tr.pts.length - 1; i++) {
                    const a = tr.pts[i]!;
                    const b = tr.pts[i + 1]!;
                    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
                    segLens.push(l);
                    totalMm += l;
                }
                if (totalMm < 1e-4) continue;

                let accMm = 0;
                for (let i = 0; i < tr.pts.length - 1; i++) {
                    const a = tr.pts[i]!;
                    const b = tr.pts[i + 1]!;
                    const lMm = segLens[i] ?? 0;
                    const p0 = boardMmToWorld(a[0], a[1], transform);
                    const p1 = boardMmToWorld(b[0], b[1], transform);
                    const dx = p1.worldX - p0.worldX;
                    const dz = p1.worldZ - p0.worldZ;
                    const wLen = Math.hypot(dx, dz);
                    if (wLen < 1e-6) {
                        accMm += lMm;
                        continue;
                    }
                    const nx = (-dz / wLen) * halfW;
                    const nz = (dx / wLen) * halfW;
                    const d0 = accMm;
                    const d1 = accMm + lMm;
                    accMm = d1;

                    positions.push(
                        p0.worldX + nx, spec.y, p0.worldZ + nz,
                        p0.worldX - nx, spec.y, p0.worldZ - nz,
                        p1.worldX - nx, spec.y, p1.worldZ - nz,
                        p1.worldX + nx, spec.y, p1.worldZ + nz
                    );
                    alongs.push(d0, d0, d1, d1);
                    totals.push(totalMm, totalMm, totalMm, totalMm);
                    births.push(birth, birth, birth, birth);
                    across.push(0.5, -0.5, -0.5, 0.5);
                    indices.push(vBase, vBase + 1, vBase + 2, vBase, vBase + 2, vBase + 3);
                    vBase += 4;
                }
            }

            if (indices.length === 0) continue;
            const geo = new THREE.BufferGeometry();
            geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
            geo.setAttribute('aAlong', new THREE.Float32BufferAttribute(alongs, 1));
            geo.setAttribute('aTotal', new THREE.Float32BufferAttribute(totals, 1));
            geo.setAttribute('aBirth', new THREE.Float32BufferAttribute(births, 1));
            geo.setAttribute('aAcross', new THREE.Float32BufferAttribute(across, 1));
            geo.setIndex(indices);

            const col = new THREE.Color(spec.colorHex);
            const mat = new THREE.ShaderMaterial({
                vertexShader: LIVE_TRACE_VERT,
                fragmentShader: LIVE_TRACE_FRAG,
                uniforms: {
                    uNowSec: { value: nowSec },
                    uDuration: { value: this.drawDurationSec },
                    uColor: { value: new THREE.Vector3(col.r, col.g, col.b) },
                    uOpacity: { value: spec.opacity },
                },
                transparent: true,
                depthTest: false,
                depthWrite: false,
                side: THREE.DoubleSide,
            });
            const mesh = new THREE.Mesh(geo, mat);
            mesh.name = `pcb3d_live_layer_${spec.key}`;
            mesh.renderOrder = spec.order;
            mesh.raycast = () => {};
            targetGroup.add(mesh);
            this.materials.push(mat);
        }

        return nowSec <= this.activeUntilSec;
    }
}

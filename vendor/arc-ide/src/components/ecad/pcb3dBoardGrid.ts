import * as THREE from 'three';
import type { PcbBoardToWorldTransform } from './pcb3dChoreography';
import type { Pcb3dLockSide } from './pcb3dPlacementEngine';

export const PCB3D_BOARD_GRID_NAME = '__arc_pcb3d_board_grid__';

export interface Pcb3dBoardGridOverlay {
    group: THREE.Group;
    topMesh: THREE.Mesh;
    bottomMesh: THREE.Mesh;
    material: THREE.ShaderMaterial;
    substrateMidY: number;
    dispose: () => void;
}

/**
 * Computes clean CAD major and macro grid intervals from the user's selected minor snap step
 * (e.g. 0.1 mm -> major 1.0 mm / macro 5.0 mm; 0.25 mm -> major 1.0 mm / macro 5.0 mm;
 * 1.27 mm -> major 2.54 mm / macro 12.7 mm).
 */
export function computeCadGridTiers(gridStepMm: number): {
    minorMm: number;
    majorMm: number;
    macroMm: number;
} {
    const minor = Number.isFinite(gridStepMm) && gridStepMm > 1e-4 ? gridStepMm : 0.1;
    let majorMult = 10;
    if (Math.abs(minor - 0.25) < 1e-4) majorMult = 4;
    else if (Math.abs(minor - 0.5) < 1e-4) majorMult = 2;
    else if (Math.abs(minor - 0.2) < 1e-4) majorMult = 5;
    else if (Math.abs(minor - 0.05) < 1e-4) majorMult = 10;
    else if (Math.abs(minor - 0.025) < 1e-4) majorMult = 4;
    else if (Math.abs(minor - 1.27) < 1e-4) majorMult = 2;
    else if (Math.abs(minor - 2.54) < 1e-4) majorMult = 5;
    else if (minor >= 1.0) majorMult = 5;

    const major = minor * majorMult;
    const macro = major * 5;
    return { minorMm: minor, majorMm: major, macroMm: macro };
}

const VERTEX_SHADER = /* glsl */ `
varying vec3 vWorldPos;
varying vec2 vBoardUv;
void main() {
    vBoardUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const FRAGMENT_SHADER = /* glsl */ `
uniform vec2 uBoardScale;
uniform vec2 uBoardOffset;
uniform float uMinorStepMm;
uniform float uMajorStepMm;
uniform float uMacroStepMm;
uniform float uOpacityScale;
varying vec3 vWorldPos;
varying vec2 vBoardUv;

float gridLineAlpha(vec2 coordMm, float stepMm, float lineWidthPx, float minCellPx, float fullCellPx) {
    vec2 scaled = coordMm / max(stepMm, 1e-4);
    vec2 deriv = fwidth(scaled);
    float maxDeriv = max(deriv.x, deriv.y);
    if (maxDeriv <= 1e-6) return 0.0;
    float cellPx = 1.0 / maxDeriv;
    float densityFade = smoothstep(minCellPx, fullCellPx, cellPx);
    if (densityFade <= 0.001) return 0.0;
    vec2 distToLine = abs(fract(scaled - 0.5) - 0.5) / max(deriv, vec2(1e-5));
    float d = min(distToLine.x, distToLine.y);
    float line = 1.0 - smoothstep(lineWidthPx - 0.5, lineWidthPx + 0.5, d);
    return line * densityFade;
}

float gridDotAlpha(vec2 coordMm, float stepMm, float minCellPx, float fullCellPx) {
    vec2 scaled = coordMm / max(stepMm, 1e-4);
    vec2 deriv = fwidth(scaled);
    float maxDeriv = max(deriv.x, deriv.y);
    if (maxDeriv <= 1e-6) return 0.0;
    float cellPx = 1.0 / maxDeriv;
    float densityFade = smoothstep(minCellPx, fullCellPx, cellPx);
    if (densityFade <= 0.001) return 0.0;
    vec2 distPx = abs(fract(scaled - 0.5) - 0.5) / max(deriv, vec2(1e-5));
    float r = length(distPx);
    float dotMask = 1.0 - smoothstep(1.15, 1.95, r);
    return dotMask * densityFade;
}

void main() {
    if (vBoardUv.x < 0.002 || vBoardUv.x > 0.998 || vBoardUv.y < 0.002 || vBoardUv.y > 0.998) discard;
    vec2 safeScale = vec2(
        abs(uBoardScale.x) > 1e-7 ? uBoardScale.x : 0.001,
        abs(uBoardScale.y) > 1e-7 ? uBoardScale.y : 0.001
    );
    vec2 mm = (vWorldPos.xz - uBoardOffset) / safeScale;

    float minorA = gridLineAlpha(mm, uMinorStepMm, 0.42, 6.0, 15.0);
    float minorDot = gridDotAlpha(mm, uMinorStepMm, 14.0, 26.0);
    float majorA = gridLineAlpha(mm, uMajorStepMm, 0.56, 7.0, 18.0);
    float macroA = gridLineAlpha(mm, uMacroStepMm, 0.70, 8.0, 20.0);

    // Gently dim grid when zoomed far out so full-board view stays crisp & uncluttered,
    // while keeping fine 0.1 mm alignment hairlines clear when zoomed in.
    vec2 macroDeriv = fwidth(mm / max(uMacroStepMm, 1e-4));
    float macroCellPx = 1.0 / max(max(macroDeriv.x, macroDeriv.y), 1e-5);
    float zoomFade = mix(0.36, 1.0, smoothstep(8.0, 34.0, macroCellPx));

    vec3 minorCol = vec3(0.84, 0.92, 0.98);
    vec3 majorCol = vec3(0.68, 0.86, 0.98);
    vec3 macroCol = vec3(0.76, 0.91, 1.0);

    float aMinor = max(minorA * 0.095, minorDot * 0.17);
    float aMajor = majorA * 0.155;
    float aMacro = macroA * 0.215;

    float alpha = max(aMinor, max(aMajor, aMacro)) * uOpacityScale * zoomFade;
    if (alpha < 0.008) discard;

    vec3 col = minorCol;
    if (aMajor >= aMinor && aMajor >= aMacro) col = majorCol;
    else if (aMacro >= aMinor) col = macroCol;

    gl_FragColor = vec4(col, alpha);
}
`;

/**
 * Builds a zero-lag GPU-shader CAD millimeter grid overlay mounted flush on the PCB board's
 * top (`F.Cu`) and bottom (`B.Cu`) surfaces, aligned 1:1 with KiCad board coordinates (`mm`).
 * Supports fine snap steps down to 0.01 / 0.1 mm with crisp screen-space antialiased lines.
 */
export function createPcb3dBoardGridOverlay(
    substrateBox: THREE.Box3,
    boardToWorld: PcbBoardToWorldTransform | null,
    gridStepMm: number
): Pcb3dBoardGridOverlay {
    const size = substrateBox.getSize(new THREE.Vector3());
    const center = substrateBox.getCenter(new THREE.Vector3());
    const width = Math.max(size.x, 0.005);
    const depth = Math.max(size.z, 0.005);
    const substrateMidY = (substrateBox.min.y + substrateBox.max.y) * 0.5;
    // Place grid flush above top soldermask/copper & below bottom soldermask/copper
    const surfaceLift = Math.max(size.y * 0.12, 0.00018);

    const tiers = computeCadGridTiers(gridStepMm);
    const sx = boardToWorld && Math.abs(boardToWorld.scaleX) > 1e-7 ? boardToWorld.scaleX : 0.001;
    const sz = boardToWorld && Math.abs(boardToWorld.scaleZ) > 1e-7 ? boardToWorld.scaleZ : 0.001;
    const ox = boardToWorld ? boardToWorld.offsetX : substrateBox.min.x;
    const oz = boardToWorld ? boardToWorld.offsetZ : substrateBox.min.z;

    const material = new THREE.ShaderMaterial({
        vertexShader: VERTEX_SHADER,
        fragmentShader: FRAGMENT_SHADER,
        uniforms: {
            uBoardScale: { value: new THREE.Vector2(sx, sz) },
            uBoardOffset: { value: new THREE.Vector2(ox, oz) },
            uMinorStepMm: { value: tiers.minorMm },
            uMajorStepMm: { value: tiers.majorMm },
            uMacroStepMm: { value: tiers.macroMm },
            uOpacityScale: { value: 1.0 },
        },
        transparent: true,
        depthWrite: false,
        depthTest: true,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
        side: THREE.FrontSide,
    });

    const geo = new THREE.PlaneGeometry(Math.max(width * 0.996, 1e-4), Math.max(depth * 0.996, 1e-4));
    geo.rotateX(-Math.PI / 2);

    const topMesh = new THREE.Mesh(geo, material);
    topMesh.name = 'pcb3d_board_grid_top';
    topMesh.position.set(center.x, substrateBox.max.y + surfaceLift, center.z);
    topMesh.renderOrder = 25;
    topMesh.raycast = () => {};

    const bottomMesh = new THREE.Mesh(geo, material);
    bottomMesh.name = 'pcb3d_board_grid_bottom';
    bottomMesh.position.set(center.x, substrateBox.min.y - surfaceLift, center.z);
    bottomMesh.rotation.x = Math.PI;
    bottomMesh.renderOrder = 25;
    bottomMesh.raycast = () => {};

    // Crisp 3D Board TOP edge indicator along board top (-Y KiCad / min.z) perimeter edge
    const markerSize = Math.max(width, depth) * 0.09;
    const clampedMarker = Math.min(Math.max(markerSize, 0.008), 0.022);
    let northGeo: THREE.PlaneGeometry | null = null;
    let northMat: THREE.MeshBasicMaterial | null = null;
    let northTex: THREE.CanvasTexture | null = null;
    const northEdgeZ = sz >= 0 ? substrateBox.min.z - clampedMarker * 0.72 : substrateBox.max.z + clampedMarker * 0.72;
    if (typeof document !== 'undefined') {
        const cvs = document.createElement('canvas');
        cvs.width = 192;
        cvs.height = 128;
        const ctx = cvs.getContext('2d');
        if (ctx) {
            ctx.clearRect(0, 0, 192, 128);
            ctx.fillStyle = '#38BDF8';
            ctx.beginPath();
            ctx.moveTo(96, 14);
            ctx.lineTo(124, 58);
            ctx.lineTo(106, 58);
            ctx.lineTo(106, 70);
            ctx.lineTo(86, 70);
            ctx.lineTo(86, 58);
            ctx.lineTo(68, 58);
            ctx.closePath();
            ctx.fill();
            ctx.font = '700 38px ui-monospace, SFMono-Regular, Menlo, monospace';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillStyle = '#E2E8F0';
            ctx.fillText('TOP', 96, 102);
            northTex = new THREE.CanvasTexture(cvs);
            northTex.colorSpace = THREE.SRGBColorSpace;
            northGeo = new THREE.PlaneGeometry(clampedMarker * 1.5, clampedMarker);
            northGeo.rotateX(-Math.PI / 2);
            if (sz < 0) northGeo.rotateY(Math.PI);
            northMat = new THREE.MeshBasicMaterial({
                map: northTex,
                transparent: true,
                depthWrite: false,
                side: THREE.DoubleSide,
            });
        }
    }

    const group = new THREE.Group();
    group.name = PCB3D_BOARD_GRID_NAME;
    group.add(topMesh);
    group.add(bottomMesh);
    if (northGeo && northMat) {
        const northMesh = new THREE.Mesh(northGeo, northMat);
        northMesh.name = 'pcb3d_board_north_marker';
        northMesh.position.set(center.x, substrateBox.max.y + surfaceLift * 1.4, northEdgeZ);
        northMesh.renderOrder = 26;
        northMesh.raycast = () => {};
        group.add(northMesh);
    }

    const overlay: Pcb3dBoardGridOverlay = {
        group,
        topMesh,
        bottomMesh,
        material,
        substrateMidY,
        dispose: () => {
            geo.dispose();
            material.dispose();
            northGeo?.dispose();
            northMat?.dispose();
            northTex?.dispose();
        },
    };
    group.userData.__pcb3dBoardGridOverlay = overlay;
    return overlay;
}

/**
 * Updates in-PCB CAD grid step uniforms and top/bottom surface visibility based on
 * toolbar `showGrid`, selected `gridStepMm`, active `lockSide`, and camera elevation.
 */
export function syncPcb3dBoardGridOverlay(
    overlay: Pcb3dBoardGridOverlay | null,
    opts: {
        showGrid: boolean;
        gridStepMm: number;
        lockSide: Pcb3dLockSide;
        cameraY: number;
    }
): void {
    if (!overlay) return;
    const tiers = computeCadGridTiers(opts.gridStepMm);
    const u = overlay.material.uniforms;
    u.uMinorStepMm.value = tiers.minorMm;
    u.uMajorStepMm.value = tiers.majorMm;
    u.uMacroStepMm.value = tiers.macroMm;

    if (!opts.showGrid) {
        overlay.group.visible = false;
        overlay.topMesh.visible = false;
        overlay.bottomMesh.visible = false;
        return;
    }

    overlay.group.visible = true;
    if (opts.lockSide === 'top') {
        overlay.topMesh.visible = true;
        overlay.bottomMesh.visible = false;
        u.uOpacityScale.value = 1.0;
    } else if (opts.lockSide === 'bottom') {
        overlay.topMesh.visible = false;
        overlay.bottomMesh.visible = true;
        u.uOpacityScale.value = 1.0;
    } else {
        const viewingTop = opts.cameraY >= overlay.substrateMidY - 0.0005;
        overlay.topMesh.visible = viewingTop;
        overlay.bottomMesh.visible = !viewingTop;
        u.uOpacityScale.value = 0.82;
    }
}

import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

export interface Pcb3dStudioLightingRig {
    hemiLight: THREE.HemisphereLight;
    keyLight: THREE.DirectionalLight;
    fillLight: THREE.DirectionalLight;
    bottomFillLight: THREE.DirectionalLight;
    envTarget?: THREE.WebGLRenderTarget;
}

/**
 * High-fidelity vibrant studio lighting & environment rig for PCB 3D visualization.
 * Matches the Mcad3DViewer (Product 3D Viewer) standard:
 * - PMREM RoomEnvironment for realistic PBR reflections and vibrant colors
 * - ACESFilmicToneMapping with 1.08 exposure
 * - Studio 4-point directional & hemisphere lighting for balanced top and bottom visibility
 */
export function applyPcb3dStudioLighting(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    isSoftwareGl: boolean
): Pcb3dStudioLightingRig {
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.94;
    renderer.shadowMap.enabled = false;

    // PMREM Room Environment for rich specular highlights and vibrant PBR materials
    let envTarget: THREE.WebGLRenderTarget | undefined;
    try {
        const pmrem = new THREE.PMREMGenerator(renderer);
        pmrem.compileEquirectangularShader();
        const roomEnv = new RoomEnvironment();
        envTarget = pmrem.fromScene(roomEnv);
        scene.environment = envTarget.texture;
        roomEnv.dispose();
        pmrem.dispose();
    } catch (e) {
        console.warn('[Pcb3D] Failed to compile RoomEnvironment:', e);
    }

    // 1. Uniform hemisphere ambient fill (neutral daylight sky, dark slate ground)
    const hemiLight = new THREE.HemisphereLight(0xf8fafc, 0x475569, 0.56);
    scene.add(hemiLight);

    // 2. Warm Key Light from top-front-right (matches Product 3D Viewer)
    const keyLight = new THREE.DirectionalLight(0xfffbeb, 1.12);
    keyLight.position.set(100, 140, 110);
    scene.add(keyLight);

    // 3. Cool Fill Light from top-rear-left (matches Product 3D Viewer)
    const fillLight = new THREE.DirectionalLight(0x93c5fd, 0.46);
    fillLight.position.set(-90, -80, -70);
    scene.add(fillLight);

    // 4. Underside / Bottom Fill Light (ensures bottom layer has vibrant color & full clarity)
    const bottomFillLight = new THREE.DirectionalLight(0xfffbeb, 1.04);
    bottomFillLight.position.set(85, -135, 70);
    scene.add(bottomFillLight);

    return { hemiLight, keyLight, fillLight, bottomFillLight, envTarget };
}

export function fitPcb3dStudioShadows(
    rig: Pcb3dStudioLightingRig | null,
    rootGroup: THREE.Object3D,
    center: THREE.Vector3,
    radius: number,
    isSoftwareGl: boolean
): void {
    if (!rig) return;
    const r = Math.max(radius, 0.01);

    rig.keyLight.position.set(center.x + r * 2.0, center.y + r * 2.8, center.z + r * 2.2);
    rig.keyLight.target.position.copy(center);
    rig.keyLight.target.updateMatrixWorld();

    rig.fillLight.position.set(center.x - r * 1.8, center.y + r * 1.6, center.z - r * 1.4);
    rig.fillLight.target.position.copy(center);
    rig.fillLight.target.updateMatrixWorld();

    rig.bottomFillLight.position.set(center.x + r * 1.4, center.y - r * 2.6, center.z + r * 1.1);
    rig.bottomFillLight.target.position.copy(center);
    rig.bottomFillLight.target.updateMatrixWorld();
}

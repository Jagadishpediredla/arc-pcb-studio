import * as THREE from 'three';

export type PcbSurfaceLayer =
    | 'part'
    | 'outer-copper-top'
    | 'outer-copper-bottom'
    | 'inner-copper'
    | 'soldermask'
    | 'silkscreen'
    | 'fr4-core';

export interface SurfaceClassificationInput {
    pcbRole: 'part' | 'substrate' | 'copper';
    meshName?: string;
    worldBox: THREE.Box3;
    material: THREE.Material;
    substrateBox: THREE.Box3;
    substrateThickness: number;
    boardSpanX: number;
    boardSpanZ: number;
}

const WARM_COPPER_LIFT = new THREE.Color(0xe8be6b);
const STUDIO_PCB_FR4_CORE = new THREE.Color(0x063621);
const STUDIO_SOLDERMASK_GREEN = new THREE.Color(0x0b633c);
const SILKSCREEN_WHITE = new THREE.Color(0xf8fafc);

/**
 * Dynamically tightens perspective near/far clip planes around the active camera-to-board
 * distance so the 24-bit depth buffer keeps sub-micron precision across macro close-ups,
 * zoomed-out full-board views, and shallow grazing angles (eliminating far/near Z-fighting
 * between FR4 core, copper pours, soldermask, and silkscreen).
 */
export function syncDynamicPcbClipPlanes(
    camera: THREE.PerspectiveCamera,
    target: THREE.Vector3,
    boardRadius: number
): void {
    const r = Math.max(boardRadius, 0.005);
    const dist = Math.max(camera.position.distanceTo(target), r * 0.001);
    // Keep near tight during macro close-ups & fly-throughs so components/board edges never clip,
    // scaling near up gently only at far orbit distances to preserve 24-bit depth precision.
    const farOutNear = dist > r * 4.0
        ? Math.min(dist * 0.05, (dist - r * 3.5) * 0.08)
        : 0;
    const nextNear = Math.max(farOutNear, Math.min(dist * 0.004, r * 0.002), 0.00012);
    const nextFar = Math.max(dist + r * 8.0, nextNear * 200, r * 12);

    const nearChanged = Math.abs(nextNear - camera.near) / Math.max(camera.near, 1e-6) > 0.04;
    const farChanged = Math.abs(nextFar - camera.far) / Math.max(camera.far, 1e-6) > 0.08;
    if (nearChanged || farChanged) {
        camera.near = nextNear;
        camera.far = nextFar;
        camera.updateProjectionMatrix();
    }
}

/**
 * Prepares KiCad GLTF materials for 60fps WebGL while preserving soldermask translucency
 * so Top (`F.Cu`) and Bottom (`B.Cu`) copper traces remain clearly visible through the
 * emerald soldermask without Z-fighting or grazing-angle color flipping.
 */
export function preparePcbMaterialPreserveSoldermask(mat: THREE.Material): THREE.Material {
    mat.side = THREE.FrontSide;
    const anyMat = mat as any;
    const origOpacity = Number(mat.opacity ?? 1);
    const metalness = Number(anyMat.metalness ?? 0);

    // KiCad exports F.Mask / B.Mask with `transparent: true` and opacity ~0.78–0.92.
    // Preserve realistic translucency (~0.80) so underlying traces show subtle green relief
    // without allowing metallic copper pours to overpower the soldermask color.
    const isAlphaSoldermask =
        Boolean(mat.transparent) &&
        origOpacity >= 0.45 &&
        origOpacity < 0.995 &&
        !anyMat.alphaMap &&
        metalness < 0.35;

    if (isAlphaSoldermask) {
        mat.transparent = true;
        mat.opacity = Math.min(origOpacity, 0.80);
        mat.depthWrite = false;
        mat.userData = {
            ...(mat.userData || {}),
            isSoldermaskCandidate: true,
            origSoldermaskOpacity: origOpacity,
        };
    } else if (!mat.transparent) {
        mat.depthWrite = true;
    }

    if (anyMat.isMeshStandardMaterial || anyMat.isMeshPhysicalMaterial) {
        if (anyMat.envMapIntensity === undefined || anyMat.envMapIntensity < 1.0) {
            anyMat.envMapIntensity = metalness >= 0.4 ? 0.92 : 0.34;
        }
        if (typeof anyMat.roughness === 'number' && anyMat.roughness > 0.85) {
            anyMat.roughness = 0.48;
        }
        // Per-layer monotonic polygonOffset is applied in applySurfaceLayerMaterialTuning;
        // keep 3D component parts at neutral (0, 0) depth bias.
        anyMat.polygonOffset = false;
        anyMat.polygonOffsetFactor = 0;
        anyMat.polygonOffsetUnits = 0;
    }

    return mat;
}

/**
 * Classifies a board mesh into its physical PCB stackup layer so outer copper (`F.Cu` / `B.Cu`),
 * soldermask (`F.Mask` / `B.Mask`), silkscreen (`F.Silkscreen` / `B.Silkscreen`), internal copper,
 * and solid FR4 dielectric core each receive accurate depth ordering and surface readability.
 */
/** Returns true when a KiCad GLB mesh name represents routed copper traces/zones (vs pads/vias). */
function normalizeKicadMeshName(meshName?: string): string {
    return (meshName || '').trim().replace(/_\d+$/, '').toLowerCase();
}

export function isCopperTraceMeshName(meshName?: string): boolean {
    if (!meshName) return true;
    const base = normalizeKicadMeshName(meshName);
    return !base.endsWith('_pad') && !base.endsWith('_via') && !/_(pads?|vias?)$/i.test(base);
}

export function classifyPcbSurfaceLayer(input: SurfaceClassificationInput): PcbSurfaceLayer {
    const {
        pcbRole,
        meshName = '',
        worldBox,
        material,
        substrateBox,
        substrateThickness,
        boardSpanX,
        boardSpanZ,
    } = input;

    if (pcbRole === 'part') return 'part';

    const thickness = Math.max(substrateThickness, 1e-6);
    const ySpan = Math.max(0, worldBox.max.y - worldBox.min.y);
    const surfaceTol = thickness * 0.16;
    const isThinSheet = ySpan <= thickness * 0.24;
    const touchesTop = worldBox.max.y >= substrateBox.max.y - surfaceTol && worldBox.min.y >= substrateBox.min.y + thickness * 0.45;
    const touchesBottom = worldBox.min.y <= substrateBox.min.y + surfaceTol && worldBox.max.y <= substrateBox.max.y - thickness * 0.45;

    if (pcbRole === 'copper') {
        if (isThinSheet && touchesTop) return 'outer-copper-top';
        if (isThinSheet && touchesBottom) return 'outer-copper-bottom';
        return 'inner-copper';
    }

    const lowerName = normalizeKicadMeshName(meshName);
    if (/_silk(screen)?$/i.test(lowerName)) return 'silkscreen';
    if (/_(solder)?mask$/i.test(lowerName)) return 'soldermask';
    // Solid opaque FR4 dielectric core (*_PCB) must ALWAYS remain opaque even on flat Y=0 / Y=top faces!
    if (/_pcb$/i.test(lowerName)) return 'fr4-core';

    const anyMat = material as any;
    const col: THREE.Color | undefined = anyMat.color;
    const isBrightSilk =
        Boolean(col) &&
        col!.r > 0.72 &&
        col!.g > 0.72 &&
        col!.b > 0.68 &&
        !anyMat.userData?.isSoldermaskCandidate;

    if (isThinSheet && (touchesTop || touchesBottom) && isBrightSilk) {
        return 'silkscreen';
    }

    if (anyMat.userData?.isSoldermaskCandidate || material.transparent) {
        return 'soldermask';
    }

    const outsideFr4 =
        worldBox.min.y > substrateBox.max.y - thickness * 0.01 ||
        worldBox.max.y < substrateBox.min.y + thickness * 0.01;
    const spanX = worldBox.max.x - worldBox.min.x;
    const spanZ = worldBox.max.z - worldBox.min.z;
    const spansBoard = spanX > boardSpanX * 0.45 && spanZ > boardSpanZ * 0.45;
    if (outsideFr4 && isThinSheet && spansBoard && (touchesTop || touchesBottom) && !isBrightSilk) {
        return 'soldermask';
    }

    return 'fr4-core';
}

/**
 * Applies a strictly monotonic, scale-invariant outward surface relief per PCB stackup layer
 * so FR4 core < outer copper < soldermask < silkscreen maintain crisp physical Y separation
 * on both Top (+Y) and Bottom (-Y) faces without ever pushing copper into the soldermask plane.
 */
export function applyPcbSurfaceStackupRelief(
    geo: THREE.BufferGeometry,
    surfaceLayer: PcbSurfaceLayer,
    substrateThickness: number,
    substrateMidY: number
): void {
    let ratio = 0;
    if (surfaceLayer === 'outer-copper-top' || surfaceLayer === 'outer-copper-bottom') {
        // Keep copper tightly seated on FR4 (+3µm on 1.5mm FR4; KiCad already places copper +35µm above FR4)
        ratio = 0.002;
    } else if (surfaceLayer === 'soldermask') {
        // Lift soldermask cleanly outside outer copper (+21µm extra → ~33µm total copper-to-mask gap;
        // KiCad soldermask already has cutouts around exposed pads so pads stay completely uncovered)
        ratio = 0.014;
    } else if (surfaceLayer === 'silkscreen') {
        // Keep silkscreen cleanly above lifted soldermask (+30µm extra → ~34µm mask-to-silk gap)
        ratio = 0.020;
    } else {
        return;
    }

    const pos = geo.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (!pos) return;

    const mag = Math.max(substrateThickness * ratio, 1e-6);
    if (surfaceLayer === 'outer-copper-top' || surfaceLayer === 'outer-copper-bottom') {
        const offsetY = (surfaceLayer === 'outer-copper-top' ? 1 : -1) * mag;
        for (let i = 0; i < pos.count; i++) {
            pos.setY(i, pos.getY(i) + offsetY);
        }
    } else {
        // Soldermask & silkscreen meshes can contain both Top and Bottom faces — shift each vertex outward
        for (let i = 0; i < pos.count; i++) {
            const y = pos.getY(i);
            pos.setY(i, y + (y >= substrateMidY ? mag : -mag));
        }
    }
    pos.needsUpdate = true;
}


/**
 * Widens extruded outer-layer KiCad copper trace meshes (F.Cu / B.Cu) cleanly along
 * horizontal outward edge miter normals so fine 0.15mm-0.20mm tracks read crisply in 3D.
 */
export function widenOuterCopperTraceGeometries(
    geos: readonly THREE.BufferGeometry[],
    surfaceLayer: PcbSurfaceLayer,
    substrateThickness: number
): void {
    if (
        geos.length === 0 ||
        (surfaceLayer !== 'outer-copper-top' && surfaceLayer !== 'outer-copper-bottom')
    ) {
        return;
    }
    const expandDist = Math.max(substrateThickness * 0.048, 1e-6);
    const quantScale = 1000 / Math.max(substrateThickness, 1e-4);
    const dirMap = new Map<string, Array<{ x: number; z: number }>>();

    for (const geo of geos) {
        const pos = geo.getAttribute('position') as THREE.BufferAttribute | undefined;
        const norm = geo.getAttribute('normal') as THREE.BufferAttribute | undefined;
        if (!pos || !norm || norm.count !== pos.count) continue;
        for (let i = 0; i < pos.count; i++) {
            const ny = norm.getY(i);
            if (Math.abs(ny) > 0.35) continue;
            const nx = norm.getX(i);
            const nz = norm.getZ(i);
            const hLen = Math.hypot(nx, nz);
            if (hLen < 0.25) continue;
            const ux = nx / hLen;
            const uz = nz / hLen;
            const key = Math.round(pos.getX(i) * quantScale) + ',' + Math.round(pos.getZ(i) * quantScale);
            const dirs = dirMap.get(key);
            if (!dirs) {
                dirMap.set(key, [{ x: ux, z: uz }]);
            } else if (dirs.length < 8 && dirs.every((d) => d.x * ux + d.z * uz <= 0.996)) {
                dirs.push({ x: ux, z: uz });
            }
        }
    }
    if (dirMap.size === 0) return;

    const offsetMap = new Map<string, { dx: number; dz: number }>();
    for (const [key, dirs] of dirMap) {
        let sx = 0;
        let sz = 0;
        for (const d of dirs) {
            sx += d.x;
            sz += d.z;
        }
        const avgLen = Math.hypot(sx, sz);
        if (avgLen < 0.25) continue;
        const mx = sx / avgLen;
        const mz = sz / avgLen;
        const sampleDot = Math.max(0.68, mx * dirs[0]!.x + mz * dirs[0]!.z);
        const step = expandDist / sampleDot;
        offsetMap.set(key, { dx: mx * step, dz: mz * step });
    }
    if (offsetMap.size === 0) return;

    for (const geo of geos) {
        const pos = geo.getAttribute('position') as THREE.BufferAttribute | undefined;
        if (!pos) continue;
        let changed = false;
        for (let i = 0; i < pos.count; i++) {
            const px = pos.getX(i);
            const pz = pos.getZ(i);
            const key = Math.round(px * quantScale) + ',' + Math.round(pz * quantScale);
            const off = offsetMap.get(key);
            if (!off) continue;
            pos.setX(i, px + off.dx);
            pos.setZ(i, pz + off.dz);
            changed = true;
        }
        if (changed) pos.needsUpdate = true;
    }
}

export function applySurfaceLayerMaterialTuning(
    mesh: THREE.Mesh,
    surfaceLayer: PcbSurfaceLayer,
    isCopperTrace = false
): void {
    const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    if (!mat) return;
    const anyMat = mat as any;

    if (surfaceLayer === 'part') {
        const metalness = Number(anyMat.metalness ?? 0);
        const col: THREE.Color | undefined = anyMat.color?.isColor ? anyMat.color : undefined;
        if (col) {
            const lum = 0.2126 * col.r + 0.7152 * col.g + 0.0722 * col.b;
            if (metalness >= 0.42) {
                // Brushed shields (ESP32 can, USB-C shell), gold pins, silver pads: crisp metallic depth
                if (typeof anyMat.roughness === 'number') {
                    anyMat.roughness = Math.max(0.22, Math.min(anyMat.roughness, 0.38));
                }
                if (lum > 0.62 && col.r < col.b * 1.18) {
                    col.multiplyScalar(0.84);
                }
                anyMat.envMapIntensity = 0.88;
            } else if (lum < 0.42) {
                // Dark epoxy IC packages, resistors, diodes, pin header shrouds, antenna PCB
                col.multiplyScalar(0.42);
                if (typeof anyMat.roughness === 'number') {
                    anyMat.roughness = Math.max(0.38, Math.min(anyMat.roughness, 0.52));
                }
                anyMat.envMapIntensity = 0.26;
            } else if (col.r > col.b * 1.22) {
                // Ceramic MLCC capacitors (brown/tan) & warm tactile button caps (amber/yellow)
                const hsl = { h: 0, s: 0, l: 0 };
                col.getHSL(hsl);
                col.setHSL(hsl.h, Math.min(1, hsl.s + 0.20), Math.max(0.18, hsl.l * 0.78));
                if (typeof anyMat.roughness === 'number') {
                    anyMat.roughness = Math.max(0.32, Math.min(anyMat.roughness, 0.46));
                }
                anyMat.envMapIntensity = 0.34;
            } else {
                // Light switch housings, LED bodies, white plastics — prevent flat white washout
                col.multiplyScalar(0.84);
                if (typeof anyMat.roughness === 'number') {
                    anyMat.roughness = Math.max(0.48, Math.min(anyMat.roughness, 0.65));
                }
                anyMat.envMapIntensity = 0.26;
            }
        }
        anyMat.polygonOffset = false;
        anyMat.polygonOffsetFactor = 0;
        anyMat.polygonOffsetUnits = 0;
        mesh.renderOrder = 0;
        mesh.userData = { ...mesh.userData, surfaceLayer };
        return;
    }

    if (surfaceLayer === 'outer-copper-top' || surfaceLayer === 'outer-copper-bottom') {
        if (isCopperTrace) {
            // Covered traces & copper pours sit underneath translucent emerald soldermask:
            // keep moderate roughness/envMapIntensity so grazing Fresnel specular does not
            // wash the green soldermask out to gold at side angles, while traces remain legible.
            if (typeof anyMat.metalness === 'number') {
                anyMat.metalness = Math.min(anyMat.metalness, 0.32);
            }
            if (typeof anyMat.roughness === 'number') {
                anyMat.roughness = Math.max(0.36, Math.min(anyMat.roughness, 0.48));
            }
            if (anyMat.color?.isColor) {
                anyMat.color.lerp(WARM_COPPER_LIFT, 0.20);
                if (anyMat.emissive?.isColor) {
                    anyMat.emissive.copy(anyMat.color).multiplyScalar(0.05);
                    anyMat.emissiveIntensity = 1.0;
                }
            }
            anyMat.envMapIntensity = 0.45;
        } else {
            // Exposed SMD/THT pads & vias (inside soldermask cutouts): crisp metallic gold/HASL sheen
            if (typeof anyMat.metalness === 'number') {
                anyMat.metalness = Math.min(Math.max(anyMat.metalness, 0.56), 0.72);
            }
            if (typeof anyMat.roughness === 'number') {
                anyMat.roughness = Math.max(0.22, Math.min(anyMat.roughness, 0.34));
            }
            if (anyMat.color?.isColor && anyMat.emissive?.isColor) {
                anyMat.emissive.copy(anyMat.color).multiplyScalar(0.08);
                anyMat.emissiveIntensity = 1.0;
            }
            anyMat.envMapIntensity = 0.98;
        }
        // Monotonic PCB stackup depth bias:
        // FR4 (+2.5,+3.0) > inner-copper (+1.8,+2.0) > outer-copper (+1.25,+1.5) > soldermask (+0.25,+0.25) > part (0,0) > silkscreen (-0.5,-0.75)
        anyMat.polygonOffset = true;
        anyMat.polygonOffsetFactor = 1.25;
        anyMat.polygonOffsetUnits = 1.5;
        mat.transparent = false;
        mat.opacity = 1.0;
        mat.depthWrite = true;
        mesh.renderOrder = 1;
        mesh.userData = { ...mesh.userData, surfaceLayer, isOuterCopper: true, isCopperTrace };
        return;
    }

    if (surfaceLayer === 'inner-copper') {
        anyMat.polygonOffset = true;
        anyMat.polygonOffsetFactor = 1.8;
        anyMat.polygonOffsetUnits = 2.0;
        mesh.renderOrder = 0;
        mesh.userData = { ...mesh.userData, surfaceLayer, isCopperTrace };
        return;
    }

    if (surfaceLayer === 'soldermask') {
        mat.transparent = true;
        mat.opacity = Math.min(Math.max(Number(mat.opacity ?? 0.80), 0.78), 0.82);
        mat.depthWrite = false;
        if (anyMat.color?.isColor) {
            const col = anyMat.color as THREE.Color;
            // Rich studio emerald PCB green for default/green KiCad soldermask; keep custom black/blue/red hues rich
            const isGreenOrNeutral = col.g >= col.r * 0.88 && col.g >= col.b * 0.88;
            if (isGreenOrNeutral) {
                col.lerp(STUDIO_SOLDERMASK_GREEN, 0.90);
            } else {
                col.multiplyScalar(0.75);
            }
        }
        if (typeof anyMat.metalness === 'number') {
            anyMat.metalness = 0.02;
        }
        if (typeof anyMat.roughness === 'number') {
            anyMat.roughness = 0.44;
        }
        anyMat.envMapIntensity = 0.18;
        // Strictly closer in depth than outer-copper (+1.25,+1.5) at every viewing angle & zoom,
        // while staying behind 3D component bodies (0,0) so mask never bleeds over mounted parts.
        anyMat.polygonOffset = true;
        anyMat.polygonOffsetFactor = 0.25;
        anyMat.polygonOffsetUnits = 0.25;
        mesh.renderOrder = 2;
        mesh.userData = { ...mesh.userData, surfaceLayer, isSoldermask: true };
        return;
    }

    if (surfaceLayer === 'silkscreen') {
        if (anyMat.color?.isColor) {
            anyMat.color.copy(SILKSCREEN_WHITE);
            if (anyMat.emissive?.isColor) {
                anyMat.emissive.setHex(0xe2e8f0);
                anyMat.emissiveIntensity = 0.16;
            }
        }
        if (typeof anyMat.metalness === 'number') anyMat.metalness = 0.0;
        if (typeof anyMat.roughness === 'number') anyMat.roughness = 0.88;
        anyMat.envMapIntensity = 0.12;
        mat.transparent = true;
        mat.opacity = 0.96;
        mat.depthWrite = false;
        anyMat.polygonOffset = true;
        anyMat.polygonOffsetFactor = -0.5;
        anyMat.polygonOffsetUnits = -0.75;
        mesh.renderOrder = 3;
        mesh.userData = { ...mesh.userData, surfaceLayer, isSilkscreen: true };
        return;
    }

    if (surfaceLayer === 'fr4-core') {
        mat.transparent = false;
        mat.opacity = 1.0;
        mat.depthWrite = true;
        if (anyMat.color?.isColor) {
            // Deep rich emerald-forest PCB substrate prevents pale/milky washout through translucent soldermask
            anyMat.color.lerp(STUDIO_PCB_FR4_CORE, 0.92);
        }
        if (typeof anyMat.metalness === 'number') anyMat.metalness = 0.0;
        if (typeof anyMat.roughness === 'number') anyMat.roughness = 0.68;
        anyMat.envMapIntensity = 0.14;
        anyMat.polygonOffset = true;
        anyMat.polygonOffsetFactor = 2.5;
        anyMat.polygonOffsetUnits = 3.0;
        mesh.renderOrder = 0;
        mesh.userData = { ...mesh.userData, surfaceLayer };
        return;
    }

    mesh.userData = { ...mesh.userData, surfaceLayer };
}

import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { EcadStoreState, useEcadStore } from '../../stores/ecadStore';
import type { SvgCanvasAsset, SvgViewBox } from './svgCanvasUtils';
import type { Pcb2dLayerStack3DHandle, Stack3DHoverInfo, Stack3DLayerEntry } from './Pcb2dLayerStack3D';
import { loadPcb3dGlbBinary } from './pcb3dAssetCache';
import { batchStaticPcbMeshes, disposeObject3D } from './pcb3dMeshBatcher';
import { syncDynamicPcbClipPlanes } from './pcb3dCopperEnhancer';
import { pickPcb3dComponentAtNdc, resolvePcb3dComponentLabel } from './pcb3dPicking';
import { applyPcb3dStudioLighting, fitPcb3dStudioShadows, Pcb3dStudioLightingRig } from './pcb3dStudioLighting';
import { buildFallbackBare3dSlabMesh } from './pcbBareBoardRenderer';
import { applyCad3dNavMode, applyCadCursorAnchoredZoom, attachCad3dNavigation, Cad3dNavMode, createCad3dDampingTracker } from '../../utils/cad3dNavigation';
import { createCad3dFramePacer, detectIntegratedWebglGpu } from '../../utils/cad3dFramePacer';
import { findBestPcbComponentAtPoint, type ResolvedPcbComponentBox } from './pcb2dHighlightRenderer';
import { InlineTooltip } from '../Common/InlineTooltip';

interface PcbBareBoard3DViewerProps {
    layers: Stack3DLayerEntry[];
    viewBox: SvgViewBox | null;
    isActive: boolean;
    isLocked: boolean;
    navMode?: Cad3dNavMode;
    componentBoxes?: ResolvedPcbComponentBox[];
    selectedComp?: { reference: string; value?: string; side: 'top' | 'bottom' } | null;
    showFloatingCard?: boolean;
    onComponentClick?: (refDes: string) => void;
    onComponentHover?: (info: Stack3DHoverInfo | null) => void;
}

function isTauriRuntime(): boolean {
    return typeof window !== 'undefined' && Boolean((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__);
}

function disposeGroupChildren(group: THREE.Group) {
    while (group.children.length > 0) {
        const child = group.children.pop()!;
        child.traverse((obj: any) => {
            if (obj.geometry?.dispose) obj.geometry.dispose();
            if (obj.material) {
                for (const m of Array.isArray(obj.material) ? obj.material : [obj.material]) {
                    if (m?.map?.dispose) m.map.dispose();
                    if (m?.dispose) m.dispose();
                }
            }
        });
    }
}

export const PcbBareBoard3DViewer = forwardRef<Pcb2dLayerStack3DHandle, PcbBareBoard3DViewerProps>(
    (
        {
            layers,
            viewBox,
            isActive,
            isLocked,
            navMode = 'rotate',
            componentBoxes = [],
            selectedComp,
            showFloatingCard = false,
            onComponentClick,
            onComponentHover,
        },
        ref
    ) => {
        const pcb3dGlbPath = useEcadStore((s: EcadStoreState) => s.pcb3dGlbPath);
        const pcb3dRevision = useEcadStore((s: EcadStoreState) => s.pcb3dRevision);
        const project = useEcadStore((s: EcadStoreState) => s.project);
        const netlist = useEcadStore((s: EcadStoreState) => s.netlist);
        const renderPcb3d = useEcadStore((s: EcadStoreState) => s.renderPcb3d);
        const selectedRef = useEcadStore((s: EcadStoreState) => s.selectedRef);
        const selectedNet = useEcadStore((s: EcadStoreState) => s.selectedNet);
        const selectRef = useEcadStore((s: EcadStoreState) => s.selectRef);
        const selectNet = useEcadStore((s: EcadStoreState) => s.selectNet);

        const mountRef = useRef<HTMLDivElement>(null);
        const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
        const sceneRef = useRef<THREE.Scene | null>(null);
        const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
        const controlsRef = useRef<OrbitControls | null>(null);
        const lightingRigRef = useRef<Pcb3dStudioLightingRig | null>(null);
        const glbRootRef = useRef<THREE.Group | null>(null);
        const fallbackGroupRef = useRef<THREE.Group | null>(null);
        const highlightGroupRef = useRef<THREE.Group | null>(null);
        const boundsRef = useRef({ center: new THREE.Vector3(0, 0, 0), radius: 5, substrateMidY: 0 });
        const componentBoxes3dRef = useRef<Map<string, THREE.Box3>>(new Map());
        const componentGeos3dRef = useRef<Map<string, THREE.BufferGeometry>>(new Map());
        const componentSides3dRef = useRef<Map<string, 'top' | 'bottom'>>(new Map());
        const substrateBox3dRef = useRef<THREE.Box3 | null>(null);
        const requestRenderRef = useRef<(() => void) | null>(null);
        const [hasGlbLoaded, setHasGlbLoaded] = useState(false);

        const isActiveRef = useRef(isActive);
        isActiveRef.current = isActive;
        const isLockedRef = useRef(isLocked);
        isLockedRef.current = isLocked;
        const netlistRef = useRef(netlist);
        netlistRef.current = netlist;
        const projectRef = useRef(project);
        projectRef.current = project;
        const navModeRef = useRef<Cad3dNavMode>(navMode);
        navModeRef.current = navMode;
        const viewBoxRef = useRef(viewBox);
        viewBoxRef.current = viewBox;
        const componentBoxes2dRef = useRef(componentBoxes);
        componentBoxes2dRef.current = componentBoxes;
        const onComponentClickRef = useRef(onComponentClick);
        onComponentClickRef.current = onComponentClick;
        const onComponentHoverRef = useRef(onComponentHover);
        onComponentHoverRef.current = onComponentHover;
        const hasGlbLoadedRef = useRef(hasGlbLoaded);
        hasGlbLoadedRef.current = hasGlbLoaded;
        const slabDimsRef = useRef({ width: 10, height: 7 });

        const activeRef = selectedRef || selectedComp?.reference || null;

        const compCardInfo = useMemo(() => {
            if (!activeRef) return null;
            const upper = activeRef.toUpperCase();
            const netComp = (netlist?.components || []).find((c) => c.reference.toUpperCase() === upper);
            const fpMeta = (project?.pcb_footprints || []).find((f) => f.reference.toUpperCase() === upper);
            const side3d = componentSides3dRef.current.get(upper);
            const comp2d = componentBoxes.find((c) => c.reference.toUpperCase() === upper);
            const side = side3d || selectedComp?.side || comp2d?.side || (fpMeta?.layer?.includes('B.') ? 'bottom' : 'top');
            return {
                reference: netComp?.reference || fpMeta?.reference || activeRef,
                value: netComp?.value || fpMeta?.value || selectedComp?.value || '',
                side,
            };
        }, [activeRef, netlist, project, componentBoxes, selectedComp]);

        useEffect(() => {
            if (isActive && !pcb3dGlbPath && project?.pcb_path) void renderPcb3d(false);
        }, [isActive, pcb3dGlbPath, project?.pcb_path, renderPcb3d]);

        const frameCamera = useCallback((preset: 'iso' | 'top' | 'bottom' = 'iso') => {
            const camera = cameraRef.current;
            const controls = controlsRef.current;
            if (!camera || !controls) return;
            const b = boundsRef.current;
            const dist = Math.max(b.radius * 2.2, 0.04);
            controls.minDistance = Math.max(b.radius * 0.002, 0.00015);
            controls.maxDistance = Math.max(b.radius * 40, 25);
            controls.minPolarAngle = 0;
            controls.maxPolarAngle = Math.PI;
            syncDynamicPcbClipPlanes(camera, b.center, b.radius);
            controls.target.copy(b.center);
            if (preset === 'top') camera.position.set(b.center.x, b.center.y + dist, b.center.z + dist * 0.002);
            else if (preset === 'bottom') camera.position.set(b.center.x, b.center.y - dist, b.center.z + dist * 0.002);
            else camera.position.set(b.center.x + dist * 0.62, b.center.y + dist * 0.76, b.center.z + dist * 0.62);
            camera.lookAt(controls.target);
            controls.update();
            requestRenderRef.current?.();
        }, []);

        const zoomCameraBy = useCallback((factor: number) => {
            const camera = cameraRef.current;
            const controls = controlsRef.current;
            if (!camera || !controls) return;
            if (applyCadCursorAnchoredZoom({ camera, target: controls.target, minDistance: controls.minDistance, maxDistance: controls.maxDistance, distanceScale: factor })) {
                controls.update();
                requestRenderRef.current?.();
            }
        }, []);

        useImperativeHandle(ref, () => ({
            zoomBy: (factor: number) => zoomCameraBy(factor),
            resetCamera: () => frameCamera('iso'),
            setCameraPreset: (preset: 'iso' | 'top' | 'bottom') => frameCamera(preset),
        }), [frameCamera, zoomCameraBy]);

        useEffect(() => {
            const host = mountRef.current;
            if (!host) return;
            const scene = new THREE.Scene();
            scene.background = new THREE.Color(0x12151d);
            sceneRef.current = scene;

            const camera = new THREE.PerspectiveCamera(45, Math.max(host.clientWidth, 1) / Math.max(host.clientHeight, 1), 0.0002, 200);
            camera.position.set(6, 8, 6);
            cameraRef.current = camera;

            const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'default', preserveDrawingBuffer: false, alpha: false, stencil: false });
            renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.25));
            renderer.setSize(Math.max(host.clientWidth, 1), Math.max(host.clientHeight, 1));
            renderer.outputColorSpace = THREE.SRGBColorSpace;
            renderer.toneMapping = THREE.ACESFilmicToneMapping;
            renderer.toneMappingExposure = 1.08;
            host.innerHTML = '';
            host.appendChild(renderer.domElement);
            rendererRef.current = renderer;

            // Clean diffuse studio lighting without shiny reflections
            lightingRigRef.current = applyPcb3dStudioLighting(renderer, scene, false);

            const fallbackGroup = new THREE.Group();
            scene.add(fallbackGroup);
            fallbackGroupRef.current = fallbackGroup;

            const highlightGroup = new THREE.Group();
            scene.add(highlightGroup);
            highlightGroupRef.current = highlightGroup;

            const controls = new OrbitControls(camera, renderer.domElement);
            controls.enableDamping = true;
            controls.dampingFactor = 0.22;
            controls.zoomToCursor = true;
            controls.screenSpacePanning = true;
            controls.rotateSpeed = 0.9;
            controls.panSpeed = 0.95;
            controls.zoomSpeed = 1.25;
            controls.minPolarAngle = 0;
            controls.maxPolarAngle = Math.PI;
            controls.minDistance = 0.00015;
            controls.maxDistance = 25;
            controlsRef.current = controls;

            let disposed = false;
            let rafId = 0;
            let inRenderTick = false;
            let needsRender = false;
            let isControlsDragging = false;
            const dampingTracker = createCad3dDampingTracker();
            const framePacer = createCad3dFramePacer(detectIntegratedWebglGpu(renderer));

            const renderTick = () => {
                rafId = 0;
                if (disposed || !isActiveRef.current) return;
                inRenderTick = true;
                try {
                    const dampingStep = dampingTracker.step(camera, controls as any, isControlsDragging);
                    if (dampingStep.moved || needsRender) {
                        const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
                        const mode = !dampingStep.keepAlive && !isControlsDragging ? 'immediate' : isControlsDragging ? 'interact' : 'animate';
                        if (framePacer.shouldRender(nowMs, mode)) {
                            needsRender = false;
                            syncDynamicPcbClipPlanes(camera, controls.target, boundsRef.current.radius);
                            const t0 = typeof performance !== 'undefined' ? performance.now() : nowMs;
                            renderer.render(scene, camera);
                            const t1 = typeof performance !== 'undefined' ? performance.now() : t0;
                            framePacer.recordRender(t1, t1 - t0);
                        } else {
                            needsRender = true;
                        }
                    }
                    if ((dampingStep.keepAlive || needsRender) && !rafId) rafId = requestAnimationFrame(renderTick);
                } finally {
                    inRenderTick = false;
                }
            };

            const requestRender = () => {
                if (disposed || !isActiveRef.current) return;
                needsRender = true;
                if (!inRenderTick && !rafId) rafId = requestAnimationFrame(renderTick);
            };
            requestRenderRef.current = requestRender;
            const handleControlStart = () => {
                isControlsDragging = true;
                requestRender();
            };
            const handleControlChange = () => {
                if (!inRenderTick) requestRender();
            };
            const handleControlEnd = () => {
                isControlsDragging = false;
            };
            controls.addEventListener('start', handleControlStart);
            controls.addEventListener('change', handleControlChange);
            controls.addEventListener('end', handleControlEnd);

            const domEl = renderer.domElement;
            const detachNavigation = attachCad3dNavigation({
                dom: domEl,
                getCamera: () => camera,
                controls: controls as any,
                isLocked: () => isLockedRef.current,
                getNavMode: () => navModeRef.current,
                requestRender,
            });

            let pointerDownPos: { x: number; y: number; button: number } | null = null;
            const raycaster = new THREE.Raycaster();
            const mouseNdc = new THREE.Vector2();

            const resolveHitAtClient = (clientX: number, clientY: number) => {
                const rect = domEl.getBoundingClientRect();
                if (rect.width <= 0 || rect.height <= 0) return null;
                const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
                const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1;

                if (hasGlbLoadedRef.current && componentBoxes3dRef.current.size > 0) {
                    const hit3d = pickPcb3dComponentAtNdc({
                        ndcX,
                        ndcY,
                        camera,
                        componentBoxes: componentBoxes3dRef.current,
                        componentGeometries: componentGeos3dRef.current,
                        componentSides: componentSides3dRef.current,
                        substrateBox: substrateBox3dRef.current,
                        isXray: false,
                        showParts: true,
                    });
                    if (hit3d) {
                        const st = useEcadStore.getState();
                        return resolvePcb3dComponentLabel(
                            hit3d.reference,
                            hit3d.side,
                            st.netlist?.components,
                            st.project?.pcb_footprints
                        );
                    }
                }

                const fbGroup = fallbackGroupRef.current;
                const vb = viewBoxRef.current;
                if (fbGroup && vb && fbGroup.visible) {
                    mouseNdc.set(ndcX, ndcY);
                    camera.updateMatrixWorld();
                    raycaster.setFromCamera(mouseNdc, camera);
                    const hits = raycaster.intersectObjects(fbGroup.children, true);
                    if (hits.length > 0) {
                        const hit = hits[0]!;
                        const { width: planeW, height: planeH } = slabDimsRef.current;
                        const svgX = vb.minX + (hit.point.x / Math.max(planeW, 0.001) + 0.5) * vb.width;
                        const svgY = vb.minY + (hit.point.z / Math.max(planeH, 0.001) + 0.5) * vb.height;
                        return findBestPcbComponentAtPoint(
                            { x: svgX, y: svgY },
                            componentBoxes2dRef.current || [],
                            hit.point.y < 0 ? 'bottom' : 'top'
                        );
                    }
                }
                return null;
            };

            const onPointerDown = (e: PointerEvent) => {
                if (!isActiveRef.current || isLockedRef.current || e.button !== 0) return;
                pointerDownPos = { x: e.clientX, y: e.clientY, button: e.button };
            };
            const onPointerMove = (e: PointerEvent) => {
                if (!isActiveRef.current || isLockedRef.current || e.buttons !== 0) return;
                const hit = resolveHitAtClient(e.clientX, e.clientY);
                if (hit) {
                    domEl.style.cursor = 'pointer';
                    onComponentHoverRef.current?.({
                        reference: hit.reference,
                        value: hit.value,
                        side: hit.side,
                        x: e.clientX,
                        y: e.clientY,
                    });
                } else {
                    domEl.style.cursor = navModeRef.current === 'pan' ? 'move' : 'grab';
                    onComponentHoverRef.current?.(null);
                }
            };
            const onPointerUp = (e: PointerEvent) => {
                const down = pointerDownPos;
                pointerDownPos = null;
                if (!down || down.button !== 0 || e.button !== 0 || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
                const hit = resolveHitAtClient(e.clientX, e.clientY);
                if (hit && onComponentClickRef.current) onComponentClickRef.current(hit.reference);
            };
            const onPointerLeave = () => {
                pointerDownPos = null;
                onComponentHoverRef.current?.(null);
            };

            domEl.addEventListener('pointerdown', onPointerDown);
            domEl.addEventListener('pointermove', onPointerMove);
            domEl.addEventListener('pointerup', onPointerUp);
            domEl.addEventListener('pointerleave', onPointerLeave);

            const resizeObserver = new ResizeObserver(() => {
                if (disposed || !host) return;
                const w = host.clientWidth;
                const h = host.clientHeight;
                if (w <= 0 || h <= 0) return;
                camera.aspect = w / h;
                camera.updateProjectionMatrix();
                renderer.setSize(w, h);
                requestRender();
            });
            resizeObserver.observe(host);

            return () => {
                disposed = true;
                requestRenderRef.current = null;
                if (rafId) cancelAnimationFrame(rafId);
                resizeObserver.disconnect();
                detachNavigation();
                domEl.removeEventListener('pointerdown', onPointerDown);
                domEl.removeEventListener('pointermove', onPointerMove);
                domEl.removeEventListener('pointerup', onPointerUp);
                domEl.removeEventListener('pointerleave', onPointerLeave);
                controls.removeEventListener('start', handleControlStart);
                controls.removeEventListener('change', handleControlChange);
                controls.removeEventListener('end', handleControlEnd);
                controls.dispose();
                for (const g of componentGeos3dRef.current.values()) g.dispose();
                componentGeos3dRef.current.clear();
                if (glbRootRef.current) {
                    scene.remove(glbRootRef.current);
                    disposeObject3D(glbRootRef.current);
                    glbRootRef.current = null;
                }
                if (fallbackGroupRef.current) {
                    disposeGroupChildren(fallbackGroupRef.current);
                    fallbackGroupRef.current = null;
                }
                if (highlightGroupRef.current) {
                    disposeGroupChildren(highlightGroupRef.current);
                    scene.remove(highlightGroupRef.current);
                    highlightGroupRef.current = null;
                }
                renderer.dispose();
                rendererRef.current = null;
                sceneRef.current = null;
                cameraRef.current = null;
                controlsRef.current = null;
            };
        }, []);

        useEffect(() => {
            if (controlsRef.current) applyCad3dNavMode(controlsRef.current as any, navMode);
        }, [navMode]);

        // 3D component footprint highlighting logic
        useEffect(() => {
            const hlGroup = highlightGroupRef.current;
            const scene = sceneRef.current;
            if (!hlGroup || !scene) return;

            disposeGroupChildren(hlGroup);

            if (!activeRef && !selectedNet) {
                requestRenderRef.current?.();
                return;
            }

            const add3dHighlight = (refUpper: string, colorHex: number) => {
                const box = componentBoxes3dRef.current.get(refUpper);
                const geo = componentGeos3dRef.current.get(refUpper);
                const side = componentSides3dRef.current.get(refUpper) || 'top';
                const mat = new THREE.MeshBasicMaterial({
                    color: colorHex,
                    transparent: true,
                    opacity: 0.82,
                    depthWrite: false,
                    polygonOffset: true,
                    polygonOffsetFactor: -2,
                    polygonOffsetUnits: -2,
                });

                if (geo) {
                    const mesh = new THREE.Mesh(geo, mat);
                    mesh.renderOrder = 20;
                    hlGroup.add(mesh);
                    return { center: box ? box.getCenter(new THREE.Vector3()) : null, side };
                }

                if (box && !box.isEmpty()) {
                    const size = box.getSize(new THREE.Vector3());
                    const center = box.getCenter(new THREE.Vector3());
                    const boxGeo = new THREE.BoxGeometry(
                        Math.max(size.x * 1.05, 0.0008),
                        Math.max(size.y * 1.05, 0.0004),
                        Math.max(size.z * 1.05, 0.0008)
                    );
                    boxGeo.translate(center.x, center.y, center.z);
                    const mesh = new THREE.Mesh(boxGeo, mat);
                    mesh.renderOrder = 20;
                    hlGroup.add(mesh);
                    return { center, side };
                }

                const vb = viewBoxRef.current;
                const comp2d = (componentBoxes2dRef.current || []).find(
                    (c) => c.reference.trim().toUpperCase() === refUpper
                );
                if (comp2d && vb) {
                    const { width: planeW, height: planeH } = slabDimsRef.current;
                    const slabX = ((comp2d.cx - vb.minX) / Math.max(vb.width, 0.001) - 0.5) * planeW;
                    const slabZ = ((comp2d.cy - vb.minY) / Math.max(vb.height, 0.001) - 0.5) * planeH;
                    const slabW = Math.max((comp2d.width / Math.max(vb.width, 0.001)) * planeW, 0.04);
                    const slabH = Math.max((comp2d.height / Math.max(vb.height, 0.001)) * planeH, 0.04);
                    const slabY = comp2d.side === 'bottom' ? -0.09 : 0.09;

                    const planeGeo = new THREE.PlaneGeometry(slabW, slabH);
                    planeGeo.rotateX(comp2d.side === 'bottom' ? Math.PI / 2 : -Math.PI / 2);
                    planeGeo.translate(slabX, slabY, slabZ);
                    const mesh = new THREE.Mesh(planeGeo, mat);
                    mesh.renderOrder = 20;
                    hlGroup.add(mesh);
                    return { center: new THREE.Vector3(slabX, slabY, slabZ), side: comp2d.side };
                }

                return null;
            };

            if (selectedNet) {
                const netObj = (netlist?.nets || []).find((n) => n.name === selectedNet);
                const netRefs = Array.from(
                    new Set((netObj?.nodes || []).map((nd) => nd.ref_des.trim().toUpperCase()))
                );
                for (const r of netRefs) {
                    if (activeRef && r === activeRef.trim().toUpperCase()) continue;
                    add3dHighlight(r, 0x10b981);
                }
            }

            if (activeRef) {
                const upper = activeRef.trim().toUpperCase();
                const side = componentSides3dRef.current.get(upper) || compCardInfo?.side || 'top';
                const color = side === 'bottom' ? 0xf59e0b : 0x0ea5e9;
                const hl = add3dHighlight(upper, color);

                const cam = cameraRef.current;
                const ctrl = controlsRef.current;
                if (hl?.center && cam && ctrl) {
                    ctrl.target.lerp(hl.center, 0.6);
                    ctrl.update();
                }
            }

            requestRenderRef.current?.();
        }, [activeRef, selectedNet, hasGlbLoaded, viewBox, netlist, project, compCardInfo?.side]);

        useEffect(() => {
            const scene = sceneRef.current;
            const renderer = rendererRef.current;
            if (!scene || !renderer || !pcb3dGlbPath) return;

            let cancelled = false;
            const loader = new GLTFLoader();

            const onLoaded = (gltf: any) => {
                if (cancelled) {
                    disposeObject3D(gltf.scene);
                    return;
                }

                const knownRefs = (netlistRef.current?.components || []).map((c) => c.reference);
                const pcbFootprints = projectRef.current?.pcb_footprints || [];
                const batched = batchStaticPcbMeshes(gltf.scene, { knownRefs, pcbFootprints, pcbBoardBounds: projectRef.current?.pcb_board_bounds });

                for (const g of componentGeos3dRef.current.values()) g.dispose();
                componentGeos3dRef.current.clear();
                if (glbRootRef.current) {
                    scene.remove(glbRootRef.current);
                    disposeObject3D(glbRootRef.current);
                }

                glbRootRef.current = batched.group;
                substrateBox3dRef.current = batched.substrateBox.isEmpty() ? null : batched.substrateBox.clone();
                componentBoxes3dRef.current = batched.componentBoxes;
                componentGeos3dRef.current = batched.componentHighlightGeometries;
                componentSides3dRef.current = batched.componentSides;
                scene.add(batched.group);
                if (fallbackGroupRef.current) fallbackGroupRef.current.visible = false;

                const targetBox = !batched.substrateBox.isEmpty()
                    ? batched.substrateBox
                    : new THREE.Box3().setFromObject(batched.group);
                const center = targetBox.getCenter(new THREE.Vector3());
                const sphere = targetBox.getBoundingSphere(new THREE.Sphere());
                boundsRef.current = {
                    center,
                    radius: sphere.radius || 0.05,
                    substrateMidY: (targetBox.min.y + targetBox.max.y) * 0.5,
                };
                fitPcb3dStudioShadows(lightingRigRef.current, batched.group, center, sphere.radius || 0.05, false);
                setHasGlbLoaded(true);
                frameCamera('iso');
            };

            loadPcb3dGlbBinary(pcb3dGlbPath, pcb3dRevision)
                .then((buf: ArrayBuffer) => {
                    if (!cancelled) loader.parse(buf, '', onLoaded, () => {});
                })
                .catch(() => {
                    const glbUrl = `${convertFileSrc(pcb3dGlbPath)}?r=${encodeURIComponent(pcb3dRevision || '0')}`;
                    if (!cancelled) loader.load(glbUrl, onLoaded, undefined, () => {});
                });
            return () => {
                cancelled = true;
            };
        }, [pcb3dGlbPath, pcb3dRevision, frameCamera]);

        useEffect(() => {
            const fbGroup = fallbackGroupRef.current;
            const renderer = rendererRef.current;
            if (!fbGroup || !renderer || !viewBox || layers.length === 0) return;

            fbGroup.visible = !hasGlbLoaded;
            if (hasGlbLoaded) return;
            disposeGroupChildren(fbGroup);

            const assetMap = new Map<string, SvgCanvasAsset>();
            for (const entry of layers) assetMap.set(entry.name, entry.asset);

            const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy() || 1);
            const built = buildFallbackBare3dSlabMesh(assetMap, viewBox, maxAniso);
            if (!built) return;

            slabDimsRef.current = { width: built.planeW, height: built.planeH };
            fbGroup.add(built.mesh);
            boundsRef.current = {
                center: new THREE.Vector3(0, 0, 0),
                radius: Math.hypot(built.planeW, built.planeH) * 0.55,
                substrateMidY: 0,
            };
            frameCamera('iso');
        }, [layers, viewBox, hasGlbLoaded, frameCamera]);

        return (
            <div className="relative w-full h-full overflow-hidden">
                <div
                    ref={mountRef}
                    onDoubleClick={() => {
                        if (!isLockedRef.current) frameCamera('iso');
                    }}
                    className={`w-full h-full ${navMode === 'pan' ? 'cursor-move' : 'cursor-grab active:cursor-grabbing'}`}
                />

                {showFloatingCard && compCardInfo && (
                    <div
                        onMouseDown={(e) => e.stopPropagation()}
                        className="absolute top-3 right-3 z-20 flex items-center gap-2"
                    >
                        <div
                            className="h-9 rounded-xl bg-card px-2 flex items-center gap-1.5 text-[11px] text-text-primary"
                            style={{ boxShadow: '0 6px 18px rgba(0, 0, 0, 0.45)' }}
                        >
                            <InlineTooltip
                                label={compCardInfo.side === 'bottom' ? 'Bottom' : 'Top'}
                                side="bottom"
                                className="inline-flex items-center"
                            >
                                <span
                                    className={`w-5 h-5 rounded-md bg-elevated flex items-center justify-center shrink-0 ${
                                        compCardInfo.side === 'bottom' ? 'text-[#FBBF24]' : 'text-[#38BDF8]'
                                    }`}
                                >
                                    <span className="material-symbols-outlined text-[13px]">
                                        {compCardInfo.side === 'bottom' ? 'arrow_downward' : 'arrow_upward'}
                                    </span>
                                </span>
                            </InlineTooltip>
                            <span className="font-mono font-semibold text-white">
                                {compCardInfo.reference}
                            </span>
                            {compCardInfo.value && (
                                <span className="text-text-secondary max-w-[110px] truncate">
                                    {compCardInfo.value}
                                </span>
                            )}
                            <InlineTooltip label="Clear" side="bottom" className="inline-flex items-center">
                                <button
                                    type="button"
                                    onClick={() => {
                                        selectRef(null);
                                        selectNet(null);
                                    }}
                                    className="w-6 h-6 rounded-md bg-elevated hover:bg-[#252C3A] text-[#94A3B8] hover:text-white flex items-center justify-center cursor-pointer transition-colors border-0"
                                >
                                    <span className="material-symbols-outlined text-[14px]">close</span>
                                </button>
                            </InlineTooltip>
                        </div>
                    </div>
                )}
            </div>
        );
    }
);

PcbBareBoard3DViewer.displayName = 'PcbBareBoard3DViewer';

import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { Pcb2dLayerMode } from '../../stores/ecadStore';
import type { SvgCanvasAsset, SvgViewBox } from './svgCanvasUtils';
import {
    applyCad3dNavMode,
    applyCadCursorAnchoredZoom,
    attachCad3dNavigation,
    Cad3dNavMode,
    createCad3dDampingTracker,
} from '../../utils/cad3dNavigation';
import {
    findBestPcbComponentAtPoint,
    type ResolvedPcbComponentBox,
} from './pcb2dHighlightRenderer';

export interface Stack3DLayerEntry {
    name: string;
    asset: SvgCanvasAsset;
    color: string;
}

export interface Stack3DSelectionBox {
    reference: string;
    side: 'top' | 'bottom';
    cx: number;
    cy: number;
    width: number;
    height: number;
}

export interface Stack3DHoverInfo {
    reference: string;
    value?: string;
    side: 'top' | 'bottom';
    x: number;
    y: number;
}

export interface Pcb2dLayerStack3DHandle {
    zoomBy: (factor: number) => void;
    resetCamera: () => void;
    setCameraPreset: (preset: 'iso' | 'top' | 'bottom') => void;
}

interface Pcb2dLayerStack3DProps {
    layers: Stack3DLayerEntry[];
    viewBox: SvgViewBox | null;
    layerMode: Pcb2dLayerMode;
    activeLayerName: string | null;
    spreadPx: number;
    isActive: boolean;
    isLocked: boolean;
    componentBoxes?: ResolvedPcbComponentBox[];
    selectedComp?: Stack3DSelectionBox | null;
    selectedNetBoxes?: Stack3DSelectionBox[];
    onComponentClick?: (refDes: string) => void;
    onComponentHover?: (info: Stack3DHoverInfo | null) => void;
    onLayerClick?: (layerName: string, layerIndex: number) => void;
    navMode?: Cad3dNavMode;
}

function disposeGroupChildren(group: THREE.Group) {
    while (group.children.length > 0) {
        const child = group.children.pop()!;
        child.traverse((obj: any) => {
            if (obj.geometry?.dispose) obj.geometry.dispose();
            if (obj.material) {
                const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
                for (const m of mats) {
                    if (m?.dispose) m.dispose();
                }
            }
        });
    }
}

export const Pcb2dLayerStack3D = forwardRef<Pcb2dLayerStack3DHandle, Pcb2dLayerStack3DProps>(
    (
        {
            layers,
            viewBox,
            layerMode,
            activeLayerName,
            spreadPx,
            isActive,
            isLocked,
            componentBoxes = [],
            selectedComp = null,
            selectedNetBoxes = [],
            onComponentClick,
            onComponentHover,
            onLayerClick,
            navMode = 'rotate',
        },
        ref
    ) => {
        const mountRef = useRef<HTMLDivElement>(null);
        const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
        const sceneRef = useRef<THREE.Scene | null>(null);
        const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
        const controlsRef = useRef<OrbitControls | null>(null);
        const stackGroupRef = useRef<THREE.Group | null>(null);
        const highlightGroupRef = useRef<THREE.Group | null>(null);
        const hoverHighlightGroupRef = useRef<THREE.Group | null>(null);
        const prevLayerYRef = useRef<Map<string, number>>(new Map());
        const texturesRef = useRef<Map<HTMLCanvasElement, THREE.CanvasTexture>>(new Map());
        const requestRenderRef = useRef<(() => void) | null>(null);
        const hasFramedBoardRef = useRef(false);
        const lastFocusedRef = useRef<string | null>(null);

        const isActiveRef = useRef(isActive);
        isActiveRef.current = isActive;
        const isLockedRef = useRef(isLocked);
        isLockedRef.current = isLocked;
        const navModeRef = useRef<Cad3dNavMode>(navMode);
        navModeRef.current = navMode;
        const viewBoxRef = useRef(viewBox);
        viewBoxRef.current = viewBox;
        const componentBoxesRef = useRef(componentBoxes);
        componentBoxesRef.current = componentBoxes;
        const onComponentClickRef = useRef(onComponentClick);
        onComponentClickRef.current = onComponentClick;
        const onComponentHoverRef = useRef(onComponentHover);
        onComponentHoverRef.current = onComponentHover;
        const onLayerClickRef = useRef(onLayerClick);
        onLayerClickRef.current = onLayerClick;

        const boardDimsRef = useRef<{
            width: number;
            height: number;
            stackSpan: number;
            minY: number;
            maxY: number;
        }>({
            width: 10,
            height: 7,
            stackSpan: 2,
            minY: -0.5,
            maxY: 0.5,
        });

        const frameCameraToBoard = useCallback((preset: 'iso' | 'top' | 'bottom' = 'iso') => {
            const camera = cameraRef.current;
            const controls = controlsRef.current;
            if (!camera || !controls) return;

            const { width, height, stackSpan } = boardDimsRef.current;
            const radius = Math.max(2.5, Math.hypot(width, height, stackSpan) * 0.55);
            const dist = radius * 2.15;
            let dir: THREE.Vector3;
            if (preset === 'top') {
                dir = new THREE.Vector3(0, 1, 0.001).normalize();
            } else if (preset === 'bottom') {
                dir = new THREE.Vector3(0, -1, 0.001).normalize();
            } else {
                dir = new THREE.Vector3(0.58, 0.72, 0.68).normalize();
            }

            const minD = Math.max(1.2, Math.max(width, height) * 0.12);
            const maxD = Math.max(40, Math.max(width, height) * 8);
            controls.minDistance = minD;
            controls.maxDistance = maxD;
            controls.target.set(0, 0, 0);
            camera.position.copy(controls.target).addScaledVector(dir, dist);
            camera.lookAt(controls.target);
            controls.update();
            requestRenderRef.current?.();
        }, []);

        const zoomCameraBy = useCallback((factor: number) => {
            const camera = cameraRef.current;
            const controls = controlsRef.current;
            if (!camera || !controls) return;
            const { width, height } = boardDimsRef.current;
            const minD = Math.max(1.2, Math.max(width, height) * 0.12);
            const maxD = Math.max(40, Math.max(width, height) * 8);
            controls.minDistance = minD;
            controls.maxDistance = maxD;
            if (
                applyCadCursorAnchoredZoom({
                    camera,
                    target: controls.target,
                    minDistance: minD,
                    maxDistance: maxD,
                    distanceScale: factor,
                })
            ) {
                controls.update();
                requestRenderRef.current?.();
            }
        }, []);

        useImperativeHandle(
            ref,
            () => ({
                zoomBy: (factor: number) => zoomCameraBy(factor),
                resetCamera: () => frameCameraToBoard('iso'),
                setCameraPreset: (preset: 'iso' | 'top' | 'bottom') => frameCameraToBoard(preset),
            }),
            [frameCameraToBoard, zoomCameraBy]
        );

        // Initialize Three.js WebGLRenderer, PerspectiveCamera, and OrbitControls once
        useEffect(() => {
            const host = mountRef.current;
            if (!host) return;

            const scene = new THREE.Scene();
            scene.background = new THREE.Color('#0E1117');
            sceneRef.current = scene;

            const camera = new THREE.PerspectiveCamera(
                42,
                Math.max(host.clientWidth, 1) / Math.max(host.clientHeight, 1),
                0.05,
                400
            );
            camera.position.set(8, 10, 9);
            cameraRef.current = camera;

            const renderer = new THREE.WebGLRenderer({
                antialias: true,
                powerPreference: 'high-performance',
                preserveDrawingBuffer: true,
                alpha: false,
                stencil: false,
            });
            renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
            renderer.setSize(Math.max(host.clientWidth, 1), Math.max(host.clientHeight, 1));
            renderer.outputColorSpace = THREE.SRGBColorSpace;
            host.innerHTML = '';
            host.appendChild(renderer.domElement);
            rendererRef.current = renderer;

            const stackGroup = new THREE.Group();
            scene.add(stackGroup);
            stackGroupRef.current = stackGroup;

            const highlightGroup = new THREE.Group();
            scene.add(highlightGroup);
            highlightGroupRef.current = highlightGroup;

            const hoverHighlightGroup = new THREE.Group();
            scene.add(hoverHighlightGroup);
            hoverHighlightGroupRef.current = hoverHighlightGroup;

            const controls = new OrbitControls(camera, renderer.domElement);
            controls.enableDamping = true;
            controls.dampingFactor = 0.2;
            controls.zoomToCursor = true;
            controls.screenSpacePanning = true;
            controls.rotateSpeed = 0.9;
            controls.panSpeed = 0.95;
            controls.zoomSpeed = 1.2;
            controlsRef.current = controls;

            let disposed = false;
            let rafId = 0;
            let inRenderTick = false;
            let needsRender = false;
            let isControlsDragging = false;
            const dampingTracker = createCad3dDampingTracker();
            let lastFrameMs = typeof performance !== 'undefined' ? performance.now() : Date.now();

            const renderTick = () => {
                rafId = 0;
                if (disposed || !isActiveRef.current) return;
                inRenderTick = true;
                try {
                    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
                    const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameMs) / 1000));
                    lastFrameMs = now;

                    let layersAnimating = false;
                    const stackGrp = stackGroupRef.current;
                    if (stackGrp) {
                        for (const child of stackGrp.children) {
                            const targetY = child.userData?.targetY;
                            if (typeof targetY === 'number') {
                                const diff = Math.abs(child.position.y - targetY);
                                if (diff > 0.0015) {
                                    child.position.y = THREE.MathUtils.damp(child.position.y, targetY, 10, dt);
                                    prevLayerYRef.current.set(String(child.userData?.layerName || ''), child.position.y);
                                    layersAnimating = true;
                                } else if (diff > 0) {
                                    child.position.y = targetY;
                                    prevLayerYRef.current.set(String(child.userData?.layerName || ''), targetY);
                                }
                            }
                        }
                    }

                    const dampingStep = dampingTracker.step(camera, controls, isControlsDragging);
                    if (dampingStep.moved || layersAnimating || needsRender) {
                        needsRender = false;
                        renderer.render(scene, camera);
                    }
                    if ((dampingStep.keepAlive || layersAnimating || needsRender) && !rafId) {
                        rafId = requestAnimationFrame(renderTick);
                    }
                } finally {
                    inRenderTick = false;
                }
            };

            const requestRender = () => {
                if (disposed || !isActiveRef.current) return;
                needsRender = true;
                if (!inRenderTick && !rafId) {
                    rafId = requestAnimationFrame(renderTick);
                }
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
                controls,
                isLocked: () => isLockedRef.current,
                getNavMode: () => navModeRef.current,
                requestRender: () => requestRender(),
            });

            let pointerDownPos: { x: number; y: number; button: number } | null = null;
            const raycaster = new THREE.Raycaster();
            const mouseNdc = new THREE.Vector2();

            const onPointerDown = (e: PointerEvent) => {
                if (!isActiveRef.current || isLockedRef.current || e.button !== 0) return;
                pointerDownPos = { x: e.clientX, y: e.clientY, button: e.button };
            };

            let lastHoveredRef: string | null = null;

            const onPointerMove = (e: PointerEvent) => {
                if (!isActiveRef.current || isLockedRef.current || e.buttons !== 0) return;
                const stackGroup = stackGroupRef.current;
                const hoverGrp = hoverHighlightGroupRef.current;
                if (!stackGroup) return;

                const rect = domEl.getBoundingClientRect();
                if (rect.width <= 0 || rect.height <= 0) return;

                mouseNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
                mouseNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

                camera.updateMatrixWorld();
                raycaster.setFromCamera(mouseNdc, camera);

                const intersects = raycaster.intersectObjects(stackGroup.children, true);
                const hit = intersects.find((h) => h.object.userData?.layerName);

                if (!hit || !viewBoxRef.current) {
                    if (lastHoveredRef !== null) {
                        lastHoveredRef = null;
                        if (hoverGrp) disposeGroupChildren(hoverGrp);
                        onComponentHoverRef.current?.(null);
                        requestRender();
                    }
                    domEl.style.cursor = 'grab';
                    return;
                }

                const ud = hit.object.userData;
                const layerName = ud.layerName as string;
                const isBottom = layerName.startsWith('B.') || layerName.startsWith('B_');
                const hitSide: 'top' | 'bottom' = isBottom ? 'bottom' : 'top';

                const { width: planeW, height: planeH } = boardDimsRef.current;
                const vb = viewBoxRef.current;
                const svgX = vb.minX + (hit.point.x / Math.max(planeW, 0.001) + 0.5) * vb.width;
                const svgY = vb.minY + (hit.point.z / Math.max(planeH, 0.001) + 0.5) * vb.height;

                const bestComp = findBestPcbComponentAtPoint(
                    { x: svgX, y: svgY },
                    componentBoxesRef.current || [],
                    hitSide
                );

                if (bestComp) {
                    domEl.style.cursor = 'pointer';
                    onComponentHoverRef.current?.({
                        reference: bestComp.reference,
                        value: bestComp.value,
                        side: bestComp.side,
                        x: e.clientX,
                        y: e.clientY,
                    });

                    if (lastHoveredRef !== bestComp.reference) {
                        lastHoveredRef = bestComp.reference;
                        if (hoverGrp) {
                            disposeGroupChildren(hoverGrp);
                            const wx = ((bestComp.cx - vb.minX) / Math.max(vb.width, 0.001) - 0.5) * planeW;
                            const wz = ((bestComp.cy - vb.minY) / Math.max(vb.height, 0.001) - 0.5) * planeH;
                            const bw = Math.max(0.28, (bestComp.width / Math.max(vb.width, 0.001)) * planeW * 1.15);
                            const bh = Math.max(0.28, (bestComp.height / Math.max(vb.height, 0.001)) * planeH * 1.15);

                            const boxGeo = new THREE.PlaneGeometry(bw, bh);
                            boxGeo.rotateX(-Math.PI / 2);
                            const boxMat = new THREE.MeshBasicMaterial({
                                color: bestComp.side === 'bottom' ? 0xfbbf24 : 0x38bdf8,
                                transparent: true,
                                opacity: 0.38,
                                depthWrite: false,
                                side: THREE.DoubleSide,
                            });
                            const mesh = new THREE.Mesh(boxGeo, boxMat);
                            mesh.position.set(wx, hit.point.y + 0.003, wz);
                            hoverGrp.add(mesh);

                            const edges = new THREE.EdgesGeometry(boxGeo);
                            const lineMat = new THREE.LineBasicMaterial({
                                color: bestComp.side === 'bottom' ? 0xfbbf24 : 0x38bdf8,
                                transparent: true,
                                opacity: 0.9,
                            });
                            const line = new THREE.LineSegments(edges, lineMat);
                            line.position.set(wx, hit.point.y + 0.004, wz);
                            hoverGrp.add(line);

                            requestRender();
                        }
                    }
                } else {
                    if (lastHoveredRef !== null) {
                        lastHoveredRef = null;
                        if (hoverGrp) disposeGroupChildren(hoverGrp);
                        onComponentHoverRef.current?.(null);
                        requestRender();
                    }
                    domEl.style.cursor = 'pointer';
                }
            };

            const onPointerUp = (e: PointerEvent) => {
                const down = pointerDownPos;
                pointerDownPos = null;
                if (!down || down.button !== 0 || e.button !== 0) return;
                if (!isActiveRef.current || isLockedRef.current) return;
                if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;

                const stackGroup = stackGroupRef.current;
                if (!stackGroup) return;

                const rect = domEl.getBoundingClientRect();
                if (rect.width <= 0 || rect.height <= 0) return;

                mouseNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
                mouseNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

                camera.updateMatrixWorld();
                raycaster.setFromCamera(mouseNdc, camera);

                const intersects = raycaster.intersectObjects(stackGroup.children, true);
                const hit = intersects.find((h) => h.object.userData?.layerName);
                if (!hit) return;

                const ud = hit.object.userData;
                const layerName = ud.layerName as string;
                const origIdx = ud.origIdx as number;

                if (viewBoxRef.current && componentBoxesRef.current && componentBoxesRef.current.length > 0) {
                    const isBottom = layerName.startsWith('B.') || layerName.startsWith('B_');
                    const hitSide: 'top' | 'bottom' = isBottom ? 'bottom' : 'top';
                    const { width: planeW, height: planeH } = boardDimsRef.current;
                    const vb = viewBoxRef.current;
                    const svgX = vb.minX + (hit.point.x / Math.max(planeW, 0.001) + 0.5) * vb.width;
                    const svgY = vb.minY + (hit.point.z / Math.max(planeH, 0.001) + 0.5) * vb.height;

                    const bestComp = findBestPcbComponentAtPoint(
                        { x: svgX, y: svgY },
                        componentBoxesRef.current,
                        hitSide
                    );

                    if (bestComp && onComponentClickRef.current) {
                        onComponentClickRef.current(bestComp.reference);
                        return;
                    }
                }

                if (onLayerClickRef.current) {
                    onLayerClickRef.current(layerName, origIdx);
                }
            };

            const onPointerLeave = () => {
                pointerDownPos = null;
                if (lastHoveredRef !== null) {
                    lastHoveredRef = null;
                    const hoverGrp = hoverHighlightGroupRef.current;
                    if (hoverGrp) disposeGroupChildren(hoverGrp);
                    onComponentHoverRef.current?.(null);
                    requestRender();
                }
                if (domEl.style.cursor) domEl.style.cursor = '';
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

            const handlePrepareCapture = () => {
                if (disposed || !isActiveRef.current) return;
                controls.update();
                renderer.render(scene, camera);
            };
            window.addEventListener('ecad-prepare-capture', handlePrepareCapture);

            return () => {
                disposed = true;
                requestRenderRef.current = null;
                if (rafId) cancelAnimationFrame(rafId);
                window.removeEventListener('ecad-prepare-capture', handlePrepareCapture);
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
                for (const tex of texturesRef.current.values()) {
                    tex.dispose();
                }
                texturesRef.current.clear();
                if (highlightGroupRef.current) {
                    disposeGroupChildren(highlightGroupRef.current);
                    highlightGroupRef.current = null;
                }
                if (stackGroupRef.current) {
                    disposeGroupChildren(stackGroupRef.current);
                    stackGroupRef.current = null;
                }
                renderer.dispose();
                rendererRef.current = null;
                sceneRef.current = null;
                cameraRef.current = null;
                controlsRef.current = null;
            };
        }, [zoomCameraBy]);

        // Sync OrbitControls lock & navigation mode state
        useEffect(() => {
            if (controlsRef.current) {
                applyCad3dNavMode(controlsRef.current, navMode);
            }
        }, [navMode]);

        useEffect(() => {
            if (controlsRef.current) {
                controlsRef.current.enabled = isActive && !isLocked;
            }
            if (isActive) {
                requestRenderRef.current?.();
            }
        }, [isActive, isLocked]);

        // Rebuild 3D layer stack meshes when layers, spread, or shift selection change
        useEffect(() => {
            const stackGroup = stackGroupRef.current;
            const renderer = rendererRef.current;
            if (!stackGroup || !renderer || !viewBox) return;

            disposeGroupChildren(stackGroup);

            const maxDim = Math.max(viewBox.width, viewBox.height, 0.001);
            const planeW = (viewBox.width / maxDim) * 10;
            const planeH = (viewBox.height / maxDim) * 10;
            const worldStep = spreadPx * 0.022;

            const activeLayers =
                layerMode === 'shift' && activeLayerName
                    ? layers.filter((l) => l.name === activeLayerName)
                    : layers;

            const renderList = activeLayers.length > 0 ? activeLayers : layers;
            const count = renderList.length;
            const midIdx = (count - 1) * 0.5;
            const minY = layerMode === 'shift' ? 0 : -midIdx * worldStep;
            const maxY = layerMode === 'shift' ? 0 : midIdx * worldStep;

            boardDimsRef.current = {
                width: planeW,
                height: planeH,
                stackSpan: Math.max(1, count * worldStep),
                minY,
                maxY,
            };

            const hw = planeW * 0.5;
            const hh = planeH * 0.5;
            const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy() || 1);

            renderList.forEach((layer, idx) => {
                const origIdx = Math.max(0, layers.findIndex((l) => l.name === layer.name));
                const yOffset =
                    layerMode === 'shift'
                        ? 0
                        : (idx - midIdx) * worldStep;

                const sliceGroup = new THREE.Group();
                const startY = prevLayerYRef.current.get(layer.name) ?? (yOffset * 0.2);
                sliceGroup.position.set(0, isLockedRef.current ? yOffset : startY, 0);
                sliceGroup.userData = { layerName: layer.name, targetY: yOffset };

                // Subtle dark backing plate
                const plateGeo = new THREE.PlaneGeometry(planeW, planeH);
                plateGeo.rotateX(-Math.PI / 2);
                const plateMat = new THREE.MeshBasicMaterial({
                    color: 0x161b24,
                    transparent: true,
                    opacity: layerMode === 'shift' ? 0.42 : 0.16,
                    depthWrite: false,
                    side: THREE.DoubleSide,
                });
                const plateMesh = new THREE.Mesh(plateGeo, plateMat);
                plateMesh.userData = { layerName: layer.name, origIdx };
                sliceGroup.add(plateMesh);

                // Colored crisp border frame around layer plane
                const outlinePts = [
                    new THREE.Vector3(-hw, 0.001, -hh),
                    new THREE.Vector3(hw, 0.001, -hh),
                    new THREE.Vector3(hw, 0.001, hh),
                    new THREE.Vector3(-hw, 0.001, hh),
                ];
                const outlineGeo = new THREE.BufferGeometry().setFromPoints(outlinePts);
                const outlineMat = new THREE.LineBasicMaterial({
                    color: new THREE.Color(layer.color),
                    transparent: true,
                    opacity: 0.78,
                });
                sliceGroup.add(new THREE.LineLoop(outlineGeo, outlineMat));

                // Crisp high-res SVG canvas texture plane
                let tex = texturesRef.current.get(layer.asset.baseCanvas);
                if (!tex) {
                    tex = new THREE.CanvasTexture(layer.asset.baseCanvas);
                    tex.colorSpace = THREE.SRGBColorSpace;
                    tex.anisotropy = maxAniso;
                    tex.minFilter = THREE.LinearMipmapLinearFilter;
                    tex.magFilter = THREE.LinearFilter;
                    tex.needsUpdate = true;
                    texturesRef.current.set(layer.asset.baseCanvas, tex);
                }

                const artGeo = new THREE.PlaneGeometry(planeW, planeH);
                artGeo.rotateX(-Math.PI / 2);
                const artMat = new THREE.MeshBasicMaterial({
                    map: tex,
                    transparent: true,
                    blending: THREE.AdditiveBlending,
                    depthWrite: false,
                    side: THREE.DoubleSide,
                });
                const artMesh = new THREE.Mesh(artGeo, artMat);
                artMesh.position.y = 0.002;
                artMesh.userData = { layerName: layer.name, origIdx };
                sliceGroup.add(artMesh);

                stackGroup.add(sliceGroup);
            });

            if (!hasFramedBoardRef.current && renderList.length > 0) {
                hasFramedBoardRef.current = true;
                frameCameraToBoard('iso');
            } else {
                requestRenderRef.current?.();
            }
        }, [layers, viewBox, layerMode, activeLayerName, spreadPx, frameCameraToBoard]);

        // Render component & net highlights across stacked layer planes
        useEffect(() => {
            const highlightGroup = highlightGroupRef.current;
            if (!highlightGroup || !viewBox) return;

            disposeGroupChildren(highlightGroup);

            const { width: planeW, height: planeH, minY, maxY } = boardDimsRef.current;
            const activeLayers =
                layerMode === 'shift' && activeLayerName
                    ? layers.filter((l) => l.name === activeLayerName)
                    : layers;
            const renderList = activeLayers.length > 0 ? activeLayers : layers;
            const count = renderList.length;
            const midIdx = (count - 1) * 0.5;
            const worldStep = spreadPx * 0.022;

            const resolveSideCopperY = (side: 'top' | 'bottom'): number => {
                if (layerMode === 'shift' || count <= 1) return 0;
                const primaryName = side === 'bottom' ? 'B.Cu' : 'F.Cu';
                const cuIdx = renderList.findIndex((l) => l.name.toLowerCase() === primaryName.toLowerCase());
                if (cuIdx >= 0) {
                    return (cuIdx - midIdx) * worldStep;
                }
                const prefix = side === 'bottom' ? 'B.' : 'F.';
                const sideIdx = renderList.findIndex((l) => l.name.startsWith(prefix));
                if (sideIdx >= 0) {
                    return (sideIdx - midIdx) * worldStep;
                }
                return side === 'bottom' ? minY : maxY;
            };

            const mapBoxToWorld = (box: Stack3DSelectionBox) => {
                const wx = ((box.cx - viewBox.minX) / Math.max(viewBox.width, 0.001) - 0.5) * planeW;
                const wz = ((box.cy - viewBox.minY) / Math.max(viewBox.height, 0.001) - 0.5) * planeH;
                const bw = Math.max(0.28, (box.width / Math.max(viewBox.width, 0.001)) * planeW * 1.18);
                const bd = Math.max(0.28, (box.height / Math.max(viewBox.height, 0.001)) * planeH * 1.18);
                const wy = resolveSideCopperY(box.side);
                return { wx, wy, wz, bw, bd };
            };

            const addBoxMarker = (
                box: Stack3DSelectionBox & { pads?: ResolvedPcbComponentBox['pads'] },
                colorHex: number,
                fillOpacity: number,
                beaconHeight: number
            ) => {
                const { wx, wy, wz, bw, bd } = mapBoxToWorld(box);
                const hw = bw * 0.5;
                const hd = bd * 0.5;

                const fillGeo = new THREE.PlaneGeometry(bw, bd);
                fillGeo.rotateX(-Math.PI / 2);
                const fillMat = new THREE.MeshBasicMaterial({
                    color: colorHex,
                    transparent: true,
                    opacity: fillOpacity,
                    depthWrite: false,
                    side: THREE.DoubleSide,
                });
                const fillMesh = new THREE.Mesh(fillGeo, fillMat);
                fillMesh.position.set(wx, wy + 0.015, wz);
                highlightGroup.add(fillMesh);

                const framePts = [
                    new THREE.Vector3(wx - hw, wy + 0.02, wz - hd),
                    new THREE.Vector3(wx + hw, wy + 0.02, wz - hd),
                    new THREE.Vector3(wx + hw, wy + 0.02, wz + hd),
                    new THREE.Vector3(wx - hw, wy + 0.02, wz + hd),
                ];
                const frameGeo = new THREE.BufferGeometry().setFromPoints(framePts);
                const frameMat = new THREE.LineBasicMaterial({ color: colorHex });
                highlightGroup.add(new THREE.LineLoop(frameGeo, frameMat));

                // Render individual soldering pad highlights on the copper plane
                if (box.pads && box.pads.length > 0) {
                    const padColor = box.side === 'bottom' ? 0xfbbf24 : colorHex;
                    for (const pad of box.pads) {
                        const pwx = ((pad.x - viewBox.minX) / Math.max(viewBox.width, 0.001) - 0.5) * planeW;
                        const pwz = ((pad.y - viewBox.minY) / Math.max(viewBox.height, 0.001) - 0.5) * planeH;
                        const padW = Math.max(0.06, ((pad.w ?? pad.width ?? 0.5) / Math.max(viewBox.width, 0.001)) * planeW);
                        const padD = Math.max(0.06, ((pad.h ?? pad.height ?? 0.5) / Math.max(viewBox.height, 0.001)) * planeH);
                        const padGeo = new THREE.PlaneGeometry(padW, padD);
                        padGeo.rotateX(-Math.PI / 2);
                        const padMat = new THREE.MeshBasicMaterial({
                            color: padColor,
                            transparent: true,
                            opacity: 0.68,
                            depthWrite: false,
                            side: THREE.DoubleSide,
                        });
                        const padMesh = new THREE.Mesh(padGeo, padMat);
                        padMesh.position.set(pwx, wy + 0.022, pwz);
                        if (pad.angle) {
                            padMesh.rotation.y = (pad.angle * Math.PI) / 180;
                        }
                        highlightGroup.add(padMesh);
                    }
                }

                const pillarGeo = new THREE.BufferGeometry().setFromPoints([
                    new THREE.Vector3(wx, minY - 0.05, wz),
                    new THREE.Vector3(wx, maxY + beaconHeight, wz),
                ]);
                const pillarMat = new THREE.LineBasicMaterial({
                    color: colorHex,
                    transparent: true,
                    opacity: 0.9,
                });
                highlightGroup.add(new THREE.Line(pillarGeo, pillarMat));

                return { wx, wy, wz, bw, bd };
            };

            if (selectedNetBoxes.length > 0) {
                const netPts: Array<{ wx: number; wy: number; wz: number }> = [];
                for (const nb of selectedNetBoxes) {
                    if (selectedComp && nb.reference.toUpperCase() === selectedComp.reference.toUpperCase()) {
                        continue;
                    }
                    netPts.push(addBoxMarker(nb, 0x10b981, 0.22, 0.16));
                }
                if (netPts.length >= 2) {
                    const linePts: THREE.Vector3[] = [];
                    for (let i = 0; i < netPts.length - 1; i++) {
                        linePts.push(
                            new THREE.Vector3(netPts[i]!.wx, netPts[i]!.wy + 0.025, netPts[i]!.wz),
                            new THREE.Vector3(netPts[i + 1]!.wx, netPts[i + 1]!.wy + 0.025, netPts[i + 1]!.wz)
                        );
                    }
                    const netGeo = new THREE.BufferGeometry().setFromPoints(linePts);
                    const netMat = new THREE.LineBasicMaterial({
                        color: 0x10b981,
                        transparent: true,
                        opacity: 0.85,
                    });
                    highlightGroup.add(new THREE.LineSegments(netGeo, netMat));
                }
            }

            if (selectedComp) {
                const compColor = selectedComp.side === 'bottom' ? 0xfbbf24 : 0x38bdf8;
                addBoxMarker(selectedComp as Stack3DSelectionBox & { pads?: ResolvedPcbComponentBox['pads'] }, compColor, 0.34, 0.45);
            }

            requestRenderRef.current?.();
        }, [selectedComp, selectedNetBoxes, layers, viewBox, layerMode, activeLayerName, spreadPx]);

        // Smoothly aim the 3D camera toward the newly selected component
        useEffect(() => {
            const refKey = selectedComp?.reference?.toUpperCase() || null;
            if (!refKey || !selectedComp || !viewBox) {
                lastFocusedRef.current = null;
                return;
            }
            if (lastFocusedRef.current === refKey) return;
            lastFocusedRef.current = refKey;

            const camera = cameraRef.current;
            const controls = controlsRef.current;
            if (!camera || !controls) return;

            const { width: planeW, height: planeH, minY, maxY } = boardDimsRef.current;
            const wx = ((selectedComp.cx - viewBox.minX) / Math.max(viewBox.width, 0.001) - 0.5) * planeW;
            const wz = ((selectedComp.cy - viewBox.minY) / Math.max(viewBox.height, 0.001) - 0.5) * planeH;
            const wy = selectedComp.side === 'bottom' ? minY : maxY;
            const compSpan = Math.max(
                (selectedComp.width / Math.max(viewBox.width, 0.001)) * planeW,
                (selectedComp.height / Math.max(viewBox.height, 0.001)) * planeH,
                0.6
            );

            const dir = new THREE.Vector3().subVectors(camera.position, controls.target);
            if (dir.lengthSq() < 0.001) dir.set(0.58, 0.72, 0.68);
            dir.normalize();
            const targetDist = Math.min(Math.max(compSpan * 4.5, 2.8), Math.max(planeW, planeH) * 1.1);

            controls.target.set(wx, wy, wz);
            camera.position.copy(controls.target).addScaledVector(dir, targetDist);
            camera.lookAt(controls.target);
            controls.update();
            requestRenderRef.current?.();
        }, [selectedComp, viewBox]);

        return (
            <div
                ref={mountRef}
                onDoubleClick={() => {
                    if (!isLockedRef.current) frameCameraToBoard('iso');
                }}
                className={`w-full h-full ${navMode === 'pan' ? 'cursor-move' : 'cursor-grab active:cursor-grabbing'}`}
            />
        );
    }
);

Pcb2dLayerStack3D.displayName = 'Pcb2dLayerStack3D';

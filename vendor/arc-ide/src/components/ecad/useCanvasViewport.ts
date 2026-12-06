import { useCallback, useEffect, useRef, useState } from 'react';

export interface CanvasViewportState {
    /** Center X in source SVG viewBox units */
    cx: number;
    /** Center Y in source SVG viewBox units */
    cy: number;
    /** Current scale in CSS pixels per source SVG unit */
    scale: number;
    /** Scale that fits the current content cleanly inside the container */
    fittedScale: number;
}

export interface ContentBounds {
    minX: number;
    minY: number;
    width: number;
    height: number;
}

interface UseCanvasViewportOptions {
    isActive?: boolean;
    isLocked?: boolean;
    minZoomRatio?: number;
    maxZoomRatio?: number;
    /** Scale multiplier applied to fitted content (e.g. 0.90 for 10% zoom out by default) */
    defaultFitRatio?: number;
    onDraw: (ctx: CanvasRenderingContext2D, w: number, h: number, vp: CanvasViewportState, dpr: number, moving: boolean) => void;
    onSettled?: (w: number, h: number, vp: CanvasViewportState, dpr: number) => void;
}

export interface WheelClassifierState {
    lastTrackpadPanMs: number;
    lastNativeWheelPinchMs: number;
}

export function createWheelClassifierState(): WheelClassifierState {
    return {
        lastTrackpadPanMs: -Infinity,
        lastNativeWheelPinchMs: -Infinity,
    };
}

/**
 * Distinguishes between:
 * 1. 'pinch-zoom' — Laptop trackpad two-finger pinch (synthesized by OS/browser as wheel + ctrlKey/metaKey) or Ctrl+wheel
 * 2. 'trackpad-pan' — Laptop trackpad two-finger scroll (continuous pixel deltas, horizontal component, or small vertical steps)
 * 3. 'wheel-zoom' — Physical external mouse wheel detents (line/page deltaMode or discrete large vertical steps with no horizontal delta)
 */
export function classifyWheelInput(
    e: Pick<WheelEvent, 'ctrlKey' | 'metaKey' | 'deltaMode' | 'deltaX' | 'deltaY'>,
    state: WheelClassifierState,
    nowMs: number = typeof performance !== 'undefined' ? performance.now() : Date.now()
): 'pinch-zoom' | 'trackpad-pan' | 'wheel-zoom' {
    if (e.ctrlKey || e.metaKey) {
        state.lastNativeWheelPinchMs = nowMs;
        state.lastTrackpadPanMs = -Infinity;
        return 'pinch-zoom';
    }

    // Non-pixel delta modes (DOM_DELTA_LINE = 1, DOM_DELTA_PAGE = 2) are always physical mouse wheels
    if (e.deltaMode !== 0) {
        state.lastTrackpadPanMs = -Infinity;
        return 'wheel-zoom';
    }

    const absX = Math.abs(e.deltaX);
    const absY = Math.abs(e.deltaY);
    const withinTrackpadStream = nowMs - state.lastTrackpadPanMs < 180;

    // Trackpad two-finger scroll characteristics:
    // - Any horizontal movement (absX > 0)
    // - Non-integer sub-pixel deltas or small/medium pixel steps (< 96px)
    // - Non-standard deltas that are NOT discrete Windows/Linux mouse wheel notches (100px / 120px)
    // - Continuation / inertia tail of an active trackpad scroll gesture
    const isExactMouseNotch =
        absX === 0 &&
        absY >= 96 &&
        Number.isInteger(absY) &&
        (absY % 120 === 0 || absY % 100 === 0);

    if (isExactMouseNotch && !withinTrackpadStream) {
        return 'wheel-zoom';
    }

    if (absX > 0 || absY < 96 || !isExactMouseNotch || withinTrackpadStream) {
        state.lastTrackpadPanMs = nowMs;
        return 'trackpad-pan';
    }

    return 'wheel-zoom';
}

/**
 * Computes multiplicative scale factor (> 1 zooms in, < 1 zooms out) for pinch and mouse wheel zoom.
 */
export function computeWheelZoomFactor(
    e: Pick<WheelEvent, 'ctrlKey' | 'metaKey' | 'deltaMode' | 'deltaY'>,
    mode: 'pinch-zoom' | 'wheel-zoom' | 'trackpad-pan' = 'wheel-zoom'
): number {
    const rawDelta =
        e.deltaMode === 1 ? e.deltaY * 36 : e.deltaMode === 2 ? e.deltaY * 120 : e.deltaY;

    if (mode === 'pinch-zoom' || e.ctrlKey || e.metaKey) {
        // Trackpad pinch emits small pixel deltas (typically 0.5–15px per frame at 60–120Hz).
        // Ctrl + physical mouse wheel emits large deltas (>= 60px).
        if (Math.abs(rawDelta) < 55 && e.deltaMode === 0) {
            const clamped = Math.max(-45, Math.min(45, rawDelta));
            return Math.exp(-clamped * 0.0135);
        }
        const clamped = Math.max(-180, Math.min(180, rawDelta));
        return Math.exp(-clamped * 0.0026);
    }

    // Smooth trackpad vertical scroll zoom vs discrete mouse wheel notch zoom
    if (Math.abs(rawDelta) < 55 && e.deltaMode === 0) {
        const clamped = Math.max(-45, Math.min(45, rawDelta));
        return Math.exp(-clamped * 0.0085);
    }

    const clamped = Math.max(-180, Math.min(180, rawDelta));
    return Math.exp(-clamped * 0.0024);
}

export function useCanvasViewport(options: UseCanvasViewportOptions) {
    const {
        isActive = true,
        isLocked = false,
        minZoomRatio = 0.25,
        maxZoomRatio = 24,
        onDraw,
        onSettled,
    } = options;

    const isLockedRef = useRef<boolean>(isLocked);
    isLockedRef.current = isLocked;

    const containerRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const zoomLabelRef = useRef<HTMLSpanElement>(null);
    const [dragging, setDragging] = useState(false);

    const boundsRef = useRef<ContentBounds | null>(null);
    const vpRef = useRef<CanvasViewportState>({
        cx: 0,
        cy: 0,
        scale: 1,
        fittedScale: 1,
    });
    const rafRef = useRef<number>(0);
    const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const movingRef = useRef(false);
    const onDrawRef = useRef(onDraw);
    const onSettledRef = useRef(onSettled);
    onDrawRef.current = onDraw;
    onSettledRef.current = onSettled;

    const dragRef = useRef<{ active: boolean; startX: number; startY: number; startCx: number; startCy: number }>({
        active: false,
        startX: 0,
        startY: 0,
        startCx: 0,
        startCy: 0,
    });

    const animRafRef = useRef<number>(0);

    const cancelViewportAnimation = useCallback(() => {
        if (animRafRef.current) {
            cancelAnimationFrame(animRafRef.current);
            animRafRef.current = 0;
        }
    }, []);

    const updateZoomBadge = useCallback(() => {
        if (!zoomLabelRef.current) return;
        const pct = Math.round((vpRef.current.scale / Math.max(vpRef.current.fittedScale, 1e-6)) * 100);
        const label = `${pct}%`;
        if (zoomLabelRef.current.textContent !== label) zoomLabelRef.current.textContent = label;
    }, []);

    const drawNow = useCallback(() => {
        if (rafRef.current) {
            cancelAnimationFrame(rafRef.current);
            rafRef.current = 0;
        }
        const container = containerRef.current;
        const canvas = canvasRef.current;
        if (!container || !canvas) return;

        const w = container.clientWidth;
        const h = container.clientHeight;
        if (w <= 0 || h <= 0) return;

        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const targetW = Math.round(w * dpr);
        const targetH = Math.round(h * dpr);
        if (canvas.width !== targetW || canvas.height !== targetH) {
            canvas.width = targetW;
            canvas.height = targetH;
        }

        const ctx =
            canvas.getContext('2d', { alpha: false, desynchronized: true }) ||
            canvas.getContext('2d', { alpha: false });
        if (!ctx) return;

        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        onDrawRef.current(ctx, w, h, vpRef.current, dpr, movingRef.current);
        updateZoomBadge();
    }, [updateZoomBadge]);

    const scheduleDraw = useCallback(
        (withSettle = false, moving = false) => {
            if (moving) movingRef.current = true;
            if (!rafRef.current) {
                rafRef.current = requestAnimationFrame(drawNow);
            }
            if ((moving || withSettle) && settleTimerRef.current) {
                clearTimeout(settleTimerRef.current);
                settleTimerRef.current = null;
            }
            if (withSettle) {
                settleTimerRef.current = setTimeout(() => {
                    settleTimerRef.current = null;
                    if (dragRef.current.active || animRafRef.current) return;
                    const c = containerRef.current;
                    if (!c || c.clientWidth <= 0 || c.clientHeight <= 0) return;
                    if (movingRef.current) {
                        movingRef.current = false;
                        if (!rafRef.current) rafRef.current = requestAnimationFrame(drawNow);
                    }
                    const dpr = Math.min(window.devicePixelRatio || 1, 2);
                    onSettledRef.current?.(c.clientWidth, c.clientHeight, vpRef.current, dpr);
                }, 120);
            }
        },
        [drawNow]
    );

    const animateTo = useCallback(
        (targetCx: number, targetCy: number, targetScale: number, durationMs = 340) => {
            cancelViewportAnimation();
            const vp = vpRef.current;
            const minS = vp.fittedScale * minZoomRatio;
            const maxS = vp.fittedScale * maxZoomRatio;
            const clampedScale = Math.min(maxS, Math.max(minS, targetScale));

            const startCx = vp.cx;
            const startCy = vp.cy;
            const startScale = vp.scale;

            if (
                durationMs <= 0 ||
                (Math.abs(targetCx - startCx) < 1e-4 &&
                    Math.abs(targetCy - startCy) < 1e-4 &&
                    Math.abs(clampedScale - startScale) < 1e-5)
            ) {
                vpRef.current = {
                    cx: targetCx,
                    cy: targetCy,
                    scale: clampedScale,
                    fittedScale: vp.fittedScale,
                };
                scheduleDraw(true);
                return;
            }

            const startTime = typeof performance !== 'undefined' ? performance.now() : Date.now();
            const panDist = Math.hypot(targetCx - startCx, targetCy - startCy);
            const zoomRatio = Math.max(clampedScale / Math.max(startScale, 1e-6), Math.max(startScale, 1e-6) / Math.max(clampedScale, 1e-6));
            const adaptiveMs = durationMs === 340
                ? Math.round(Math.min(520, Math.max(260, 240 + panDist * 0.8 + Math.log2(Math.max(1, zoomRatio)) * 75)))
                : durationMs;
            const logSafeStart = Math.max(startScale, 1e-6);
            const logRatio = Math.max(clampedScale, 1e-6) / logSafeStart;

            const step = () => {
                const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
                const rawT = Math.min(1, Math.max(0, (now - startTime) / adaptiveMs));
                // Quintic ease-in-out (C2 continuous acceleration & deceleration) + log-space zoom
                const ease = rawT < 0.5
                    ? 16 * rawT * rawT * rawT * rawT * rawT
                    : 1 - Math.pow(-2 * rawT + 2, 5) / 2;

                vpRef.current = {
                    cx: startCx + (targetCx - startCx) * ease,
                    cy: startCy + (targetCy - startCy) * ease,
                    scale: logSafeStart * Math.pow(logRatio, ease),
                    fittedScale: vpRef.current.fittedScale,
                };
                scheduleDraw(rawT >= 1, true);

                if (rawT < 1) {
                    animRafRef.current = requestAnimationFrame(step);
                } else {
                    animRafRef.current = 0;
                }
            };

            animRafRef.current = requestAnimationFrame(step);
        },
        [cancelViewportAnimation, maxZoomRatio, minZoomRatio, scheduleDraw]
    );

    const fitToContent = useCallback(
        (bounds: ContentBounds, animate = false, scaleMultiplier?: number) => {
            boundsRef.current = bounds;
            const c = containerRef.current;
            const w = Math.max(c?.clientWidth || 800, 64);
            const h = Math.max(c?.clientHeight || 600, 64);
            const pad = 28;
            const fittedScale = Math.min(
                Math.max((w - pad * 2) / bounds.width, 1e-4),
                Math.max((h - pad * 2) / bounds.height, 1e-4)
            );
            const multiplier = typeof scaleMultiplier === 'number' ? scaleMultiplier : (options.defaultFitRatio ?? 1.0);
            const targetScale = fittedScale * multiplier;
            const targetCx = bounds.minX + bounds.width / 2;
            const targetCy = bounds.minY + bounds.height / 2;
            vpRef.current.fittedScale = fittedScale;

            if (animate) {
                animateTo(targetCx, targetCy, targetScale, 300);
                return;
            }

            cancelViewportAnimation();
            vpRef.current = {
                cx: targetCx,
                cy: targetCy,
                scale: targetScale,
                fittedScale,
            };
            scheduleDraw(true);
        },
        [animateTo, cancelViewportAnimation, scheduleDraw, options.defaultFitRatio]
    );

    const panBy = useCallback(
        (dxCssPx: number, dyCssPx: number) => {
            cancelViewportAnimation();
            const vp = vpRef.current;
            if (vp.scale <= 1e-7) return;
            vpRef.current = {
                ...vp,
                cx: vp.cx - dxCssPx / vp.scale,
                cy: vp.cy - dyCssPx / vp.scale,
            };
            scheduleDraw(true, true);
        },
        [cancelViewportAnimation, scheduleDraw]
    );

    const zoomBy = useCallback(
        (factor: number, anchorX?: number, anchorY?: number) => {
            cancelViewportAnimation();
            const c = containerRef.current;
            if (!c) return;
            const w = c.clientWidth;
            const h = c.clientHeight;
            if (w <= 0 || h <= 0) return;

            const vp = vpRef.current;
            const minS = vp.fittedScale * minZoomRatio;
            const maxS = vp.fittedScale * maxZoomRatio;
            const nextScale = Math.min(maxS, Math.max(minS, vp.scale * factor));
            if (Math.abs(nextScale - vp.scale) < 1e-7) return;

            const px = anchorX ?? w / 2;
            const py = anchorY ?? h / 2;
            const svgX = vp.cx + (px - w / 2) / vp.scale;
            const svgY = vp.cy + (py - h / 2) / vp.scale;

            vpRef.current = {
                cx: svgX - (px - w / 2) / nextScale,
                cy: svgY - (py - h / 2) / nextScale,
                scale: nextScale,
                fittedScale: vp.fittedScale,
            };
            scheduleDraw(true, true);
        },
        [cancelViewportAnimation, maxZoomRatio, minZoomRatio, scheduleDraw]
    );

    useEffect(() => {
        const el = containerRef.current;
        if (!el) return;

        el.style.touchAction = 'none';

        const classifierState = createWheelClassifierState();
        let lastGestureScale = 1;
        let activeTouchPinch: { dist: number; midX: number; midY: number } | null = null;
        const activePointers = new Map<number, { x: number; y: number }>();
        let lastPointerPinch: { dist: number; midX: number; midY: number } | null = null;

        const isInsideOverlay = (target: EventTarget | null) => {
            if (!(target instanceof Element)) return false;
            return Boolean(
                target.closest('[data-canvas-wheel-ignore="true"], [data-workspace-bottom-dock="true"], [role="dialog"]')
            );
        };

        const onWheel = (e: WheelEvent) => {
            if (isInsideOverlay(e.target)) {
                return;
            }
            e.preventDefault();
            if (isLockedRef.current) {
                e.stopPropagation();
                return;
            }
            const rect = el.getBoundingClientRect();
            const px = e.clientX - rect.left;
            const py = e.clientY - rect.top;

            const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
            const mode = classifyWheelInput(e, classifierState, nowMs);

            const absX = Math.abs(e.deltaX);
            const absY = Math.abs(e.deltaY);
            const isHorizontalSwipe = !e.ctrlKey && !e.metaKey && absX > absY * 2.2 && absX > 2;

            // Pan when Shift is held or when performing a purely horizontal 2-finger swipe.
            // Both trackpad pinch (ctrlKey/metaKey) and vertical trackpad/mouse wheel scroll zoom smoothly toward cursor.
            if (!e.ctrlKey && !e.metaKey && (e.shiftKey || isHorizontalSwipe)) {
                const dx = e.shiftKey && e.deltaX === 0 ? -e.deltaY : -e.deltaX;
                const dy = e.shiftKey && e.deltaX === 0 ? 0 : -e.deltaY;
                panBy(dx, dy);
                return;
            }

            if (absY < 0.01 && absX > 0.5 && !e.ctrlKey && !e.metaKey) {
                panBy(-e.deltaX, 0);
                return;
            }

            const factor = computeWheelZoomFactor(e, mode);
            zoomBy(factor, px, py);
        };

        // Safari / WebKit native trackpad pinch GestureEvent support
        const onGestureStart = (e: Event) => {
            if (isInsideOverlay(e.target)) return;
            e.preventDefault();
            if (isLockedRef.current) return;
            const ge = e as unknown as { scale?: number };
            lastGestureScale = typeof ge.scale === 'number' && ge.scale > 0 ? ge.scale : 1;
        };

        const onGestureChange = (e: Event) => {
            if (isInsideOverlay(e.target)) return;
            e.preventDefault();
            if (isLockedRef.current) return;
            const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
            // Avoid double-applying if WebKit also emitted a ctrlKey wheel event in the same frame
            if (nowMs - classifierState.lastNativeWheelPinchMs < 50) return;

            const ge = e as unknown as { scale?: number; clientX?: number; clientY?: number };
            const curScale = typeof ge.scale === 'number' && ge.scale > 0 ? ge.scale : 1;
            const factor = curScale / Math.max(lastGestureScale, 1e-4);
            lastGestureScale = curScale;

            const rect = el.getBoundingClientRect();
            const px = typeof ge.clientX === 'number' ? ge.clientX - rect.left : rect.width / 2;
            const py = typeof ge.clientY === 'number' ? ge.clientY - rect.top : rect.height / 2;
            zoomBy(factor, px, py);
        };

        const onGestureEnd = (e: Event) => {
            e.preventDefault();
            lastGestureScale = 1;
        };

        // Multi-pointer (PointerEvent) 2-finger pinch-to-zoom & pan support
        const onPointerDownPinch = (e: PointerEvent) => {
            if (isLockedRef.current) return;
            if (e.pointerType === 'touch' || e.pointerType === 'pen') {
                activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
                if (activePointers.size === 2) {
                    const pts = Array.from(activePointers.values());
                    const rect = el.getBoundingClientRect();
                    lastPointerPinch = {
                        dist: Math.hypot(pts[1]!.x - pts[0]!.x, pts[1]!.y - pts[0]!.y),
                        midX: (pts[0]!.x + pts[1]!.x) / 2 - rect.left,
                        midY: (pts[0]!.y + pts[1]!.y) / 2 - rect.top,
                    };
                }
            }
        };

        const onPointerMovePinch = (e: PointerEvent) => {
            if (isLockedRef.current || !activePointers.has(e.pointerId)) return;
            activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
            if (activePointers.size === 2 && lastPointerPinch) {
                const pts = Array.from(activePointers.values());
                const rect = el.getBoundingClientRect();
                const nextDist = Math.hypot(pts[1]!.x - pts[0]!.x, pts[1]!.y - pts[0]!.y);
                const nextMidX = (pts[0]!.x + pts[1]!.x) / 2 - rect.left;
                const nextMidY = (pts[0]!.y + pts[1]!.y) / 2 - rect.top;

                const panDx = nextMidX - lastPointerPinch.midX;
                const panDy = nextMidY - lastPointerPinch.midY;
                if (Math.abs(panDx) > 0.25 || Math.abs(panDy) > 0.25) {
                    panBy(panDx, panDy);
                }
                if (lastPointerPinch.dist > 4 && nextDist > 4) {
                    const factor = nextDist / lastPointerPinch.dist;
                    zoomBy(factor, nextMidX, nextMidY);
                }
                lastPointerPinch = {
                    dist: nextDist,
                    midX: nextMidX,
                    midY: nextMidY,
                };
            }
        };

        const onPointerEndPinch = (e: PointerEvent) => {
            activePointers.delete(e.pointerId);
            if (activePointers.size < 2) {
                lastPointerPinch = null;
            }
        };

        // Two-finger touch pinch-to-zoom & pan support
        const onTouchStart = (e: TouchEvent) => {
            if (isLockedRef.current) {
                e.preventDefault();
                return;
            }
            if (e.touches.length === 2) {
                e.preventDefault();
                const t0 = e.touches[0]!;
                const t1 = e.touches[1]!;
                const rect = el.getBoundingClientRect();
                activeTouchPinch = {
                    dist: Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY),
                    midX: (t0.clientX + t1.clientX) / 2 - rect.left,
                    midY: (t0.clientY + t1.clientY) / 2 - rect.top,
                };
            }
        };

        const onTouchMove = (e: TouchEvent) => {
            if (isLockedRef.current) {
                e.preventDefault();
                return;
            }
            if (e.touches.length === 2 && activeTouchPinch && activePointers.size < 2) {
                e.preventDefault();
                const t0 = e.touches[0]!;
                const t1 = e.touches[1]!;
                const rect = el.getBoundingClientRect();
                const nextDist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
                const nextMidX = (t0.clientX + t1.clientX) / 2 - rect.left;
                const nextMidY = (t0.clientY + t1.clientY) / 2 - rect.top;

                const panDx = nextMidX - activeTouchPinch.midX;
                const panDy = nextMidY - activeTouchPinch.midY;
                if (Math.abs(panDx) > 0.25 || Math.abs(panDy) > 0.25) {
                    panBy(panDx, panDy);
                }

                if (activeTouchPinch.dist > 4 && nextDist > 4) {
                    const factor = nextDist / activeTouchPinch.dist;
                    zoomBy(factor, nextMidX, nextMidY);
                }

                activeTouchPinch = {
                    dist: nextDist,
                    midX: nextMidX,
                    midY: nextMidY,
                };
            }
        };

        const onTouchEnd = () => {
            activeTouchPinch = null;
        };

        el.addEventListener('wheel', onWheel, { passive: false });
        el.addEventListener('gesturestart', onGestureStart, { passive: false });
        el.addEventListener('gesturechange', onGestureChange, { passive: false });
        el.addEventListener('gestureend', onGestureEnd, { passive: false });
        el.addEventListener('pointerdown', onPointerDownPinch, { passive: true });
        el.addEventListener('pointermove', onPointerMovePinch, { passive: true });
        el.addEventListener('pointerup', onPointerEndPinch, { passive: true });
        el.addEventListener('pointercancel', onPointerEndPinch, { passive: true });
        el.addEventListener('touchstart', onTouchStart, { passive: false });
        el.addEventListener('touchmove', onTouchMove, { passive: false });
        el.addEventListener('touchend', onTouchEnd);
        el.addEventListener('touchcancel', onTouchEnd);

        let lastRoW = el.clientWidth;
        let lastRoH = el.clientHeight;
        const ro = new ResizeObserver(() => {
            const w = el.clientWidth;
            const h = el.clientHeight;
            if (w <= 0 || h <= 0) return;
            if (w === lastRoW && h === lastRoH) return;
            lastRoW = w;
            lastRoH = h;
            const b = boundsRef.current;
            if (b) {
                const prevFitted = vpRef.current.fittedScale;
                const ratio = vpRef.current.scale / Math.max(prevFitted, 1e-6);
                const nextFitted = Math.min(
                    Math.max((w - 56) / b.width, 1e-4),
                    Math.max((h - 56) / b.height, 1e-4)
                );
                vpRef.current.fittedScale = nextFitted;
                vpRef.current.scale = nextFitted * ratio;
            }
            drawNow();
            if (onSettledRef.current) {
                if (settleTimerRef.current) {
                    clearTimeout(settleTimerRef.current);
                    settleTimerRef.current = null;
                }
                settleTimerRef.current = setTimeout(() => {
                    settleTimerRef.current = null;
                    if (dragRef.current.active || animRafRef.current) return;
                    const c = containerRef.current;
                    if (!c || c.clientWidth <= 0 || c.clientHeight <= 0) return;
                    const dpr = Math.min(window.devicePixelRatio || 1, 2);
                    onSettledRef.current?.(c.clientWidth, c.clientHeight, vpRef.current, dpr);
                }, 120);
            }
        });
        ro.observe(el);

        return () => {
            el.removeEventListener('wheel', onWheel);
            el.removeEventListener('gesturestart', onGestureStart);
            el.removeEventListener('gesturechange', onGestureChange);
            el.removeEventListener('gestureend', onGestureEnd);
            el.removeEventListener('pointerdown', onPointerDownPinch);
            el.removeEventListener('pointermove', onPointerMovePinch);
            el.removeEventListener('pointerup', onPointerEndPinch);
            el.removeEventListener('pointercancel', onPointerEndPinch);
            el.removeEventListener('touchstart', onTouchStart);
            el.removeEventListener('touchmove', onTouchMove);
            el.removeEventListener('touchend', onTouchEnd);
            el.removeEventListener('touchcancel', onTouchEnd);
            ro.disconnect();
            if (rafRef.current) {
                cancelAnimationFrame(rafRef.current);
                rafRef.current = 0;
            }
            if (animRafRef.current) {
                cancelAnimationFrame(animRafRef.current);
                animRafRef.current = 0;
            }
            if (settleTimerRef.current) {
                clearTimeout(settleTimerRef.current);
                settleTimerRef.current = null;
            }
            movingRef.current = false;
        };
    }, [drawNow, panBy, scheduleDraw, zoomBy]);

    useEffect(() => {
        if (isLocked) {
            cancelViewportAnimation();
            if (dragRef.current.active) {
                dragRef.current.active = false;
                setDragging(false);
            }
            scheduleDraw(true);
        }
    }, [isLocked, cancelViewportAnimation, scheduleDraw]);

    useEffect(() => {
        if (isActive) {
            scheduleDraw(true);
        }
    }, [isActive, scheduleDraw]);

    const flushDraw = useCallback(() => {
        if (rafRef.current) {
            cancelAnimationFrame(rafRef.current);
            rafRef.current = 0;
        }
        drawNow();
    }, [drawNow]);

    const onMouseDown = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
        if (isLockedRef.current) return;
        if (e.button !== 0 && e.button !== 1) return;
        if (e.button === 1) e.preventDefault();
        cancelViewportAnimation();
        dragRef.current = {
            active: true,
            startX: e.clientX,
            startY: e.clientY,
            startCx: vpRef.current.cx,
            startCy: vpRef.current.cy,
        };
        setDragging(true);
    }, [cancelViewportAnimation]);

    const onMouseMove = useCallback(
        (e: React.MouseEvent<HTMLDivElement>) => {
            if (isLockedRef.current || !dragRef.current.active) return false;
            const dx = e.clientX - dragRef.current.startX;
            const dy = e.clientY - dragRef.current.startY;
            const { scale, cx, cy } = vpRef.current;
            const nextCx = dragRef.current.startCx - dx / scale;
            const nextCy = dragRef.current.startCy - dy / scale;
            if (cx !== nextCx || cy !== nextCy) {
                vpRef.current.cx = nextCx;
                vpRef.current.cy = nextCy;
                scheduleDraw(false, true);
            }
            return true;
        },
        [scheduleDraw]
    );

    const endDrag = useCallback(() => {
        if (!dragRef.current.active) return;
        dragRef.current.active = false;
        setDragging(false);
        scheduleDraw(true);
    }, [scheduleDraw]);

    return {
        containerRef,
        canvasRef,
        zoomLabelRef,
        vpRef,
        dragging,
        fitToContent,
        animateTo,
        panBy,
        zoomBy,
        scheduleDraw,
        flushDraw,
        handlers: {
            onMouseDown,
            onMouseMove,
            onMouseUp: endDrag,
            onMouseLeave: endDrag,
        },
    };
}


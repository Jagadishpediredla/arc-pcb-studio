/**
 * Adaptive Dynamic Frame-Rate Pacer for 3D CAD / PCB WebGL Viewers.
 *
 * Replaces raw 60-144Hz unconstrained rendering with demand-driven adaptive pacing:
 * - Idle: 0 FPS (0% GPU / 0% CPU)
 * - Active Orbit / Pan / Zoom: Dynamic ~30-36 FPS on integrated GPUs (~45-55 FPS discrete),
 *   automatically backing off when GPU frame times rise so GPU stays < ~45% without
 *   sacrificing visual quality (lighting, materials, MSAA stay crisp).
 * - Animations / Damping Tail / Live Placement & Routing: Smooth ~24-30 FPS.
 * - Final Settle / Explicit Single Frame: Immediate render, then straight back to 0 FPS.
 */

export type Cad3dFramePaceMode = 'immediate' | 'interact' | 'animate';

export interface Cad3dFramePacer {
    readonly isIntegratedGpu: boolean;
    shouldRender(nowMs: number, mode: Cad3dFramePaceMode): boolean;
    recordRender(nowMs: number, renderDurationMs: number): void;
}

const INTEGRATED_GPU_RE =
    /intel|iris|uhd|hd graphics|vega|radeon.*graphics|mali|adreno|swiftshader|llvmpipe|basic render/i;

export function detectIntegratedWebglGpu(renderer: {
    getContext(): WebGLRenderingContext | WebGL2RenderingContext;
}): boolean {
    try {
        const gl = renderer.getContext();
        if (!gl) return true;
        const dbg = gl.getExtension('WEBGL_debug_renderer_info');
        const name = String(
            dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) || ''
        );
        return INTEGRATED_GPU_RE.test(name);
    } catch {
        return true;
    }
}

export function createCad3dFramePacer(isIntegratedGpu: boolean): Cad3dFramePacer {
    let lastRenderAtMs = 0;
    let emaRenderMs = isIntegratedGpu ? 6.0 : 3.0;

    return {
        isIntegratedGpu,
        shouldRender(nowMs: number, mode: Cad3dFramePaceMode): boolean {
            if (mode === 'immediate' || lastRenderAtMs === 0) return true;
            const elapsed = nowMs - lastRenderAtMs;
            if (elapsed < 0) return true;

            // Adaptive target interval leaves ~55%+ GPU idle headroom even during heavy orbit
            const baseMs =
                mode === 'interact'
                    ? isIntegratedGpu
                        ? 28 // ~36 FPS cap on laptop iGPU
                        : 18 // ~55 FPS cap on discrete GPU
                    : isIntegratedGpu
                      ? 36 // ~28 FPS smooth damping / live build on iGPU
                      : 24; // ~42 FPS on discrete GPU
            const maxMs = mode === 'interact' ? (isIntegratedGpu ? 44 : 34) : isIntegratedGpu ? 52 : 40;
            const adaptiveMs = Math.min(maxMs, Math.max(baseMs, emaRenderMs * (isIntegratedGpu ? 2.6 : 2.0)));
            return elapsed >= adaptiveMs;
        },
        recordRender(nowMs: number, renderDurationMs: number): void {
            lastRenderAtMs = nowMs;
            const clamped = Math.max(0.5, Math.min(60, renderDurationMs));
            emaRenderMs = emaRenderMs * 0.8 + clamped * 0.2;
        },
    };
}

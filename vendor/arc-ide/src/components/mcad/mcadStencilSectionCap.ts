/**
 * Solid Stencil Cross-Section Cap Math & Three.js Configuration Helper.
 * Turns hollow clipping-plane cuts into solid filled cross-section caps with
 * anti-Z-fighting polygonOffset so wall thickness, standoffs, and lip-and-groove
 * seams read cleanly like desktop CAD (Fusion 360 / SolidWorks).
 */

export type SectionAxis = 'x' | 'y' | 'z';

export interface SectionPlaneEquation {
  axis: SectionAxis;
  normal: [number, number, number];
  constant: number;
  worldOffset: number;
  inverted: boolean;
}

export interface StencilCapMaterialConfig {
  colorHex: number;
  roughness: number;
  metalness: number;
  polygonOffset: boolean;
  polygonOffsetFactor: number;
  polygonOffsetUnits: number;
  capNormalNudgeMm: number;
  renderOrderBase: number;
}

export const DEFAULT_STENCIL_CAP_CONFIG: StencilCapMaterialConfig = {
  colorHex: 0x38bdf8,
  roughness: 0.65,
  metalness: 0.1,
  polygonOffset: true,
  polygonOffsetFactor: -1,
  polygonOffsetUnits: -2,
  capNormalNudgeMm: 0.02,
  renderOrderBase: 20,
};

/**
 * Computes normalized Three.js plane equation `dot(normal, P) + constant >= 0`
 * for an orthogonal clipping plane at `worldOffset`.
 */
export function computeSectionPlaneEquation(
  axis: SectionAxis,
  worldOffset: number,
  inverted: boolean = false
): SectionPlaneEquation {
  const sign = inverted ? 1 : -1;
  const normal: [number, number, number] =
    axis === 'x' ? [sign, 0, 0] : axis === 'y' ? [0, sign, 0] : [0, 0, sign];
  // Three.js Plane: dot(normal, p) + constant = 0 -> at p[axis] = worldOffset, constant = -sign * worldOffset
  const constant = Number((-sign * worldOffset).toFixed(4));
  return {
    axis,
    normal,
    constant,
    worldOffset: Number(worldOffset.toFixed(4)),
    inverted,
  };
}

/**
 * Computes world-space position and Euler orientation of the stencil cap quad
 * nudged slightly along the plane normal to prevent Z-fighting on cut faces.
 */
export function computeStencilCapQuadTransform(
  eq: SectionPlaneEquation,
  boundsCenter: [number, number, number],
  maxSpanMm: number,
  nudgeMm: number = DEFAULT_STENCIL_CAP_CONFIG.capNormalNudgeMm
): {
  position: [number, number, number];
  normal: [number, number, number];
  quadSizeMm: number;
} {
  const pos: [number, number, number] = [...boundsCenter];
  const axisIdx = eq.axis === 'x' ? 0 : eq.axis === 'y' ? 1 : 2;
  pos[axisIdx] = Number((eq.worldOffset + eq.normal[axisIdx] * nudgeMm).toFixed(4));
  return {
    position: pos,
    normal: [...eq.normal],
    quadSizeMm: Number(Math.max(20, maxSpanMm * 2.2).toFixed(2)),
  };
}

/**
 * Returns WebGL renderer flags required for solid stencil cross-section caps.
 */
export function getRecommendedCadRendererFlags(isSoftwareGl: boolean) {
  return {
    antialias: !isSoftwareGl,
    stencil: true,
    alpha: false,
    preserveDrawingBuffer: true, // Needed for instant agent visual capture PNG snapshots
    powerPreference: 'high-performance' as const,
  };
}

/**
 * Guards WebGL2 `texImage3D` / `texSubImage3D` against `UNPACK_FLIP_Y_WEBGL` or
 * `UNPACK_PREMULTIPLY_ALPHA_WEBGL` state leakage from 2D CanvasTexture uploads.
 * Tracks both flags in JS after one-time initialization (zero per-frame `gl.getParameter` stalls).
 */
export function installWebgl3dTexturePixelStoreGuard(renderer: {
  getContext(): WebGLRenderingContext | WebGL2RenderingContext;
}): void {
  const gl = renderer.getContext() as (WebGL2RenderingContext & { __arc3dPixelStoreGuarded?: boolean }) | null;
  if (!gl || gl.__arc3dPixelStoreGuarded || typeof gl.texImage3D !== 'function') return;
  gl.__arc3dPixelStoreGuarded = true;

  const UNPACK_FLIP_Y = gl.UNPACK_FLIP_Y_WEBGL;
  const UNPACK_PREMULT = gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL;
  const origPixelStorei = gl.pixelStorei.bind(gl);
  const origTexImage3D = gl.texImage3D.bind(gl);
  const origTexSubImage3D = typeof gl.texSubImage3D === 'function' ? gl.texSubImage3D.bind(gl) : null;

  let flipY = false;
  let premultiplyAlpha = false;
  try {
    flipY = Boolean(gl.getParameter(UNPACK_FLIP_Y));
    premultiplyAlpha = Boolean(gl.getParameter(UNPACK_PREMULT));
  } catch {}

  gl.pixelStorei = ((pname: GLenum, param: GLint | GLboolean) => {
    if (pname === UNPACK_FLIP_Y) flipY = Boolean(param);
    else if (pname === UNPACK_PREMULT) premultiplyAlpha = Boolean(param);
    origPixelStorei(pname, param);
  }) as WebGL2RenderingContext['pixelStorei'];

  const withClean3dPixelStore = <T extends (...args: any[]) => any>(fn: T): T =>
    ((...args: any[]) => {
      const savedFlipY = flipY;
      const savedPremult = premultiplyAlpha;
      if (savedFlipY) origPixelStorei(UNPACK_FLIP_Y, 0);
      if (savedPremult) origPixelStorei(UNPACK_PREMULT, 0);
      try {
        return fn(...args);
      } finally {
        if (savedFlipY) origPixelStorei(UNPACK_FLIP_Y, 1);
        if (savedPremult) origPixelStorei(UNPACK_PREMULT, 1);
      }
    }) as T;

  gl.texImage3D = withClean3dPixelStore(origTexImage3D);
  if (origTexSubImage3D) {
    gl.texSubImage3D = withClean3dPixelStore(origTexSubImage3D);
  }
}
